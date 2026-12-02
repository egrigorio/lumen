// Helpers puros de métricas por tópico, recomendação de estudo e revisão pós-quiz (Fase 1).

export function normalizeTopicKey(topic) {
  return String(topic || '').trim().toLowerCase();
}

// Agrega desempenho por tópico a partir de `quizAttempts` para um espaço e cadeira.
export function aggregateTopicStats(quizAttempts = [], { spaceId = null, subjectId = null } = {}) {
  const byKey = new Map();
  for (const attempt of Array.isArray(quizAttempts) ? quizAttempts : []) {
    if (spaceId && (attempt.spaceId || 'study-default') !== spaceId) continue;
    if (subjectId && attempt.subject !== subjectId) continue;
    const ts = Number(attempt.t) || 0;
    for (const ans of Array.isArray(attempt.answers) ? attempt.answers : []) {
      const label = String(ans?.topic || attempt.title || '').trim();
      const key = normalizeTopicKey(label);
      if (!key) continue;
      let rec = byKey.get(key);
      if (!rec) {
        rec = { topic: label, correct: 0, total: 0, lastAttemptAt: 0 };
        byKey.set(key, rec);
      }
      rec.total += 1;
      if (ans.correct) rec.correct += 1;
      if (ts > rec.lastAttemptAt) rec.lastAttemptAt = ts;
    }
  }
  const out = new Map();
  for (const [k, rec] of byKey.entries()) {
    out.set(k, {
      ...rec,
      accuracy: rec.total > 0 ? rec.correct / rec.total : null,
    });
  }
  return out;
}

export function topicStatus(stats) {
  if (!stats || !stats.total) {
    return { status: 'new', pct: 0, label: 'Novo', pillClass: '', barColor: 'var(--border-strong)' };
  }
  const pct = Math.round((stats.correct / stats.total) * 100);
  if (pct >= 80) {
    return { status: 'mastered', pct, label: `${pct}% · Dominado`, pillClass: 'ok', barColor: 'var(--good)' };
  }
  if (pct >= 50) {
    return { status: 'progress', pct, label: `${pct}% · Em progresso`, pillClass: '', barColor: 'var(--accent)' };
  }
  return { status: 'weak', pct, label: `${pct}% · Reforçar`, pillClass: 'warn', barColor: 'var(--warn)' };
}

export function recommendedWeakTopics(topicStatsMap, { threshold = 0.75, limit = 3 } = {}) {
  const list = [];
  for (const rec of topicStatsMap.values()) {
    if (rec.total > 0 && rec.accuracy < threshold) {
      list.push({
        topic: rec.topic,
        pct: Math.round(rec.accuracy * 100),
        correct: rec.correct,
        total: rec.total,
        accuracy: rec.accuracy,
      });
    }
  }
  list.sort((a, b) => a.accuracy - b.accuracy || b.total - a.total || a.topic.localeCompare(b.topic));
  return list.slice(0, limit);
}

export function buildTopicMapRows({ topics = [], topicStats = new Map() } = {}) {
  const seen = new Set();
  const rows = [];
  const push = (topicLabel) => {
    const clean = String(topicLabel || '').trim();
    const key = normalizeTopicKey(clean);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const stats = topicStats.get(key) || { topic: clean, correct: 0, total: 0, accuracy: null, lastAttemptAt: 0 };
    rows.push({
      topic: stats.topic || clean,
      correct: stats.correct,
      total: stats.total,
      accuracy: stats.accuracy,
      lastAttemptAt: stats.lastAttemptAt,
      meta: topicStatus(stats),
    });
  };
  for (const t of topics) push(t);
  for (const rec of topicStats.values()) push(rec.topic);

  // Ordena: tópicos a reforçar primeiro, depois em progresso, novos e dominados.
  const order = { weak: 0, progress: 1, new: 2, mastered: 3 };
  rows.sort((a, b) => (order[a.meta.status] - order[b.meta.status])
    || ((a.accuracy ?? 1) - (b.accuracy ?? 1))
    || a.topic.localeCompare(b.topic));
  return rows;
}

export function buildRetryWrongQuiz(originalQuiz, wrongAnswers = []) {
  const questions = wrongAnswers
    .filter((a) => a && a.q && Array.isArray(a.options) && a.options.length >= 2)
    .map((a, idx) => ({
      id: `retry-${idx}-${Date.now()}`,
      q: a.q,
      options: a.options.slice(),
      answer: a.answer,
      explain: a.explain || '',
      topic: a.topic || originalQuiz.title || '',
    }));
  if (!questions.length) return null;
  return {
    id: `retry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: `${originalQuiz.title} · Revisão de erros`,
    subject: originalQuiz.subject,
    source: originalQuiz.source || null,
    transient: true,
    questions,
  };
}
