export const normalizeProspectDate = (value: string): string => {
  const text = value.trim().replace(/[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/, '');
  let candidate: string;
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (iso) {
    const [, year, month, day] = iso;
    candidate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  } else {
    const parts = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(text);
    if (!parts) return '';
    const [, first, second, year] = parts;
    // Older Excel imports stored the formatted M/D/YY date.
    const monthFirst = Number(second) > 12 || (year.length === 2 && Number(first) <= 12);
    const [month, day] = monthFirst ? [first, second] : [second, first];
    candidate = `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  const date = new Date(`${candidate}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== candidate ? '' : candidate;
};
