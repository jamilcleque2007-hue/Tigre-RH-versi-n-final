import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessmentSeed } from './certificationAssessmentSeed.js';
import {
  answerErrors, assessmentDraft, conformityCoverage, publicationBlockers, scoreExam, summarizeExamScores,
  type AssessmentQuestion,
} from './certificationAssessmentPolicy.js';

const settings = {
  confirmed: true, passingScore: 16, durationMinutes: 30, randomize: true, showScore: true, allowRecovery: true,
};

test('approved seeds preserve all questions and block publication without approved keys or total', () => {
  for (const [index, expected] of [[0, [20, 20]], [1, [4, 5]], [2, [10, 20]]] as const) {
    const bank = assessmentDraft.parse({ questions: assessmentSeed.campaigns[index].questions, settings });
    assert.equal(bank.questions.length, expected[0]);
    assert.equal(bank.questions.reduce((sum, question) => sum + question.points, 0), expected[1]);
    assert.ok(bank.questions.every((q) => q.key === null));
    assert.ok(publicationBlockers(bank).some((reason) => reason.includes('clave')));
    assert.equal(publicationBlockers(bank).some((reason) => reason.includes('exactamente 20')), index === 1);
  }
});

const defaultQuestion = { options: ['Opción 1', 'Opción 2'], rows: [], required: true, reinforcement: '', reviewGuide: '' };

test('single, dropdown, multiple and grid use exact server grading while text needs review', () => {
  const questions: AssessmentQuestion[] = [
    { ...defaultQuestion, id: 'a', prompt: 'Enunciado', type: 'single', key: [0], points: 4 },
    { ...defaultQuestion, id: 'b', prompt: 'Enunciado', type: 'dropdown', key: [1], points: 4 },
    { ...defaultQuestion, id: 'c', prompt: 'Enunciado', type: 'multiple', key: [0, 1], points: 4 },
    { ...defaultQuestion, id: 'd', prompt: 'Enunciado', type: 'grid', key: [0, 1], rows: ['Fila 1', 'Fila 2'], points: 4 },
    { ...defaultQuestion, id: 'e', prompt: 'Enunciado', type: 'text', key: null, reviewGuide: 'Criterio aprobado', points: 4 },
  ];
  assert.deepEqual(publicationBlockers({ questions, settings }), []);
  const partialGrid = assessmentDraft.parse({ questions: questions.map((question) =>
    question.type === 'grid' ? { ...question, key: [0, -1] } : question), settings });
  assert.ok(publicationBlockers(partialGrid).some((reason) => reason.includes('clave')));
  assert.equal(answerErrors(questions, { d: [0, -1] }, false).length, 0);
  assert.ok(answerErrors(questions, { d: [0, -1] }, true).length > 0);
  const answers = { a: [0], b: [1], c: [1, 0], d: [0, 1], e: 'Respuesta de prueba' };
  assert.deepEqual(answerErrors(questions, answers, true), []);
  const scores = scoreExam(questions, answers);
  assert.deepEqual(scores, { a: 4, b: 4, c: 4, d: 4, e: null });
  assert.deepEqual(summarizeExamScores(scores, 16), { total: null, status: 'En revisión' });
  assert.deepEqual(summarizeExamScores({ ...scores, e: 0 }, 16), { total: 16, status: 'Aprobado' });
  assert.deepEqual(summarizeExamScores({ ...scores, e: 3, a: 0 }, 16), { total: 15, status: 'No aprobado' });
});

test('conformity coverage is independent of declaration and preserves pending status', () => {
  assert.equal(conformityCoverage([...Array(8).fill('Completo'), 'Parcial', 'No recibido']), 80);
  assert.equal(conformityCoverage([]), null);
});

test('images belong to prompts and allow graded choices or written answers', () => {
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVxkAAAAASUVORK5CYII=';
  const question = { ...defaultQuestion, prompt: 'Analiza el caso', id: 'case', type: 'single', points: 10,
    image, link: 'https://example.org/caso', key: [1] };
  const draft = assessmentDraft.parse({ settings, questions: [question,
    { ...question, id: 'written', prompt: '', type: 'text', key: null, reviewGuide: 'Explica el caso' }] });
  assert.deepEqual(publicationBlockers(draft), []);
  assert.equal(draft.questions[0].image, image);
  assert.equal(draft.questions[0].link, question.link);
  assert.equal(assessmentDraft.safeParse({ settings, questions: [{ ...question, link: 'javascript:alert(1)' }] }).success, false);
  assert.equal(assessmentDraft.safeParse({ settings, questions: [{ ...question, image: 'data:image/svg+xml;base64,AAAA' }] }).success, false);
  assert.equal(assessmentDraft.safeParse({ settings, questions: [{ ...question, type: 'image' }] }).success, false);
  const missing = { ...draft.questions[1], image: '' };
  assert.ok(publicationBlockers({ ...draft, questions: [draft.questions[0], missing] }).length);
  assert.ok(answerErrors(draft.questions, { case: [1] }, true).length);
  const answers = { case: [1], written: 'Mi respuesta' };
  assert.deepEqual(answerErrors(draft.questions, answers, true), []);
  assert.deepEqual(scoreExam(draft.questions, answers), { case: 10, written: null });
  assert.equal(scoreExam(draft.questions, { ...answers, case: [0] }).case, 0);
});
