import { getPostgresPool } from '../postgres.js';
import { assessmentSeed } from './certificationAssessmentSeed.js';

let ready: Promise<void> | undefined;

export const ensureCertificationAssessmentSchema = () => {
  if (!ready) {
    ready = migrate().catch((error: unknown) => {
      ready = undefined;
      throw error;
    });
  }
  return ready;
};

const migrate = async () => {
  const client = await getPostgresPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(741466, 4)');
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS tigre_rh;
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_exam_bank (
        campaign text PRIMARY KEY,
        revision integer NOT NULL DEFAULT 1,
        draft jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_exam_version (
        campaign text NOT NULL REFERENCES tigre_rh.cert_exam_bank(campaign),
        version integer NOT NULL CHECK (version > 0),
        content jsonb NOT NULL,
        published_by text NOT NULL,
        published_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (campaign, version)
      );
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_exam_attempt (
        id uuid PRIMARY KEY,
        generation_id text NOT NULL,
        participant_id text NOT NULL,
        campaign text NOT NULL,
        version integer NOT NULL,
        number integer NOT NULL CHECK (number > 0),
        actor text NOT NULL,
        question_order jsonb NOT NULL,
        answers jsonb NOT NULL DEFAULT '{}'::jsonb,
        scores jsonb NOT NULL DEFAULT '{}'::jsonb,
        started_at timestamptz NOT NULL DEFAULT now(),
        deadline_at timestamptz,
        submitted_at timestamptz,
        checked_at timestamptz,
        total numeric,
        status text NOT NULL DEFAULT 'En curso',
        UNIQUE (generation_id, participant_id, number),
        FOREIGN KEY (campaign, version) REFERENCES tigre_rh.cert_exam_version(campaign, version)
      );
      CREATE INDEX IF NOT EXISTS cert_exam_attempt_due
        ON tigre_rh.cert_exam_attempt (deadline_at) WHERE submitted_at IS NULL;
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_exam_recovery (
        generation_id text NOT NULL,
        participant_id text NOT NULL,
        number integer NOT NULL CHECK (number > 1),
        authorized_by text NOT NULL,
        authorized_at timestamptz NOT NULL DEFAULT now(),
        reason text NOT NULL,
        PRIMARY KEY (generation_id, participant_id, number)
      );
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_exam_item (
        campaign text NOT NULL REFERENCES tigre_rh.cert_exam_bank(campaign),
        exam_id text NOT NULL,
        draft jsonb NOT NULL,
        revision integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(campaign, exam_id)
      );
      ALTER TABLE tigre_rh.cert_exam_version ADD COLUMN IF NOT EXISTS exam_id text NOT NULL DEFAULT 'theory1';
      ALTER TABLE tigre_rh.cert_exam_attempt ADD COLUMN IF NOT EXISTS exam_id text NOT NULL DEFAULT 'theory1';
      ALTER TABLE tigre_rh.cert_exam_attempt ADD COLUMN IF NOT EXISTS verified_dni text;
      ALTER TABLE tigre_rh.cert_exam_recovery ADD COLUMN IF NOT EXISTS exam_id text NOT NULL DEFAULT 'theory1';
      CREATE UNIQUE INDEX IF NOT EXISTS cert_exam_attempt_per_exam
        ON tigre_rh.cert_exam_attempt(generation_id, participant_id, exam_id, number);
      ALTER TABLE tigre_rh.cert_exam_attempt DROP CONSTRAINT IF EXISTS cert_exam_attempt_generation_id_participant_id_number_key;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='tigre_rh.cert_exam_recovery'::regclass
                   AND contype='p' AND array_length(conkey,1)=3) THEN
          ALTER TABLE tigre_rh.cert_exam_recovery DROP CONSTRAINT cert_exam_recovery_pkey,
            ADD PRIMARY KEY (generation_id,participant_id,exam_id,number);
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_declaration_version (
        campaign text NOT NULL REFERENCES tigre_rh.cert_exam_bank(campaign),
        version integer NOT NULL CHECK (version > 0),
        text text NOT NULL,
        topics jsonb NOT NULL,
        published_by text NOT NULL,
        published_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (campaign, version)
      );
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_conformity (
        generation_id text NOT NULL,
        participant_id text NOT NULL,
        campaign text NOT NULL,
        version integer NOT NULL,
        actor text NOT NULL,
        answers jsonb NOT NULL,
        declaration text NOT NULL,
        observations text NOT NULL,
        accepted_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (generation_id, participant_id),
        FOREIGN KEY (campaign, version) REFERENCES tigre_rh.cert_declaration_version(campaign, version)
      );
      CREATE TABLE IF NOT EXISTS tigre_rh.cert_historical_form (
        id uuid PRIMARY KEY,
        generation_id text NOT NULL,
        participant_id text NOT NULL,
        campaign text NOT NULL,
        occurred_on date NOT NULL,
        origin text NOT NULL,
        fingerprint text UNIQUE NOT NULL,
        content jsonb NOT NULL,
        imported_by text NOT NULL,
        imported_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS cert_historical_enrollment
        ON tigre_rh.cert_historical_form (generation_id, participant_id);
    `);
    for (const campaign of assessmentSeed.campaigns) {
      await client.query(`
        INSERT INTO tigre_rh.cert_exam_bank (campaign, draft) VALUES ($1, $2)
        ON CONFLICT (campaign) DO NOTHING
      `, [campaign.campaign, JSON.stringify({
        questions: campaign.questions,
        settings: {
          confirmed: false, passingScore: null, durationMinutes: null,
          randomize: false, showScore: false, allowRecovery: false,
        },
      })]);
      await client.query(`
        INSERT INTO tigre_rh.cert_exam_item(campaign,exam_id,draft)
        SELECT $1, exam_id, $2::jsonb FROM (VALUES ('theory2'), ('practical')) exams(exam_id)
        ON CONFLICT DO NOTHING
      `, [campaign.campaign, JSON.stringify({ questions: [], settings: {
        confirmed: false, passingScore: 16, durationMinutes: null,
        randomize: false, showScore: false, allowRecovery: false,
      } })]);
      // The complete declaration is independent of the exam. Keep all existing versions.
      await client.query(`
        INSERT INTO tigre_rh.cert_declaration_version (campaign, version, text, topics, published_by)
        SELECT $1, 1, $2, $3::jsonb, 'TigreRH_Examenes_Constancias.json'
        WHERE NOT EXISTS (SELECT 1 FROM tigre_rh.cert_declaration_version WHERE campaign = $1)
        ON CONFLICT (campaign, version) DO NOTHING
      `, [campaign.campaign, assessmentSeed.declaration, JSON.stringify([...assessmentSeed.commonTopics, ...campaign.topics])]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
