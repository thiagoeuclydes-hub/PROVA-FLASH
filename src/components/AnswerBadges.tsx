import type { ExamQuestion, ScannedAnswer } from '../types';

interface AnswerBadgesProps {
  answers: ScannedAnswer[];
  questions: ExamQuestion[];
  showOpenDetails?: boolean;
}

export function AnswerBadges({
  answers,
  questions,
  showOpenDetails = false,
}: AnswerBadgesProps) {
  if (!answers || answers.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {answers.map((ans, idx) => {
          const q = questions.find((item) => Number(item.num) === Number(ans.num)) || questions[idx];
          const num = Number(ans.num) || idx + 1;

          if (q?.type === 'open' || ans.type === 'open') {
            const pct = Math.round((ans.openScore || 0) * 100);
            const isOk = (ans.openScore || 0) >= 0.7;
            const isPartial = !isOk && (ans.openScore || 0) > 0;
            const gab = q?.expectedAnswer ? q.expectedAnswer.slice(0, 16) : 'Livre';
            const cls = isOk
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : isPartial
              ? 'bg-amber-50 border-amber-200 text-amber-800'
              : 'bg-rose-50 border-rose-200 text-rose-800';

            return (
              <span
                key={ans.num}
                title={
                  ans.writtenText
                    ? `Resposta: ${ans.writtenText}${ans.feedback ? ` (${ans.feedback})` : ''}`
                    : ans.feedback || 'Questão aberta'
                }
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${cls}`}
              >
                <span>{num}.</span>
                <span>{pct}%</span>
                <span className="font-normal opacity-85">(Gab:{gab})</span>
                <span>{isOk ? '✓' : isPartial ? '~' : '✗'}</span>
              </span>
            );
          }

          const official = q?.answer || '';
          const selected = ans.selected || '';
          const isOk = Boolean(selected && official && selected === official);

          return (
            <span
              key={ans.num}
              title={
                isOk
                  ? `Questão ${num}: Correta (${selected})`
                  : `Questão ${num}: Marcada ${selected || 'em branco'} · Gabarito ${official}`
              }
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${
                isOk
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <span>{num}.</span>
              <span>{selected || '-'}</span>
              {official && <span className="font-normal opacity-85">(Gab:{official})</span>}
              <span>{isOk ? '✓' : '✗'}</span>
            </span>
          );
        })}
      </div>

      {showOpenDetails &&
        answers.some((a) => a.type === 'open' && (a.writtenText || a.feedback)) && (
          <div className="pt-1.5 border-t border-slate-200 space-y-1 text-[11px] text-slate-600">
            {answers
              .filter((a) => a.type === 'open' && (a.writtenText || a.feedback))
              .map((a) => (
                <div key={a.num}>
                  <span className="font-mono font-bold text-slate-800">{a.num}.</span>{' '}
                  <span className="font-mono uppercase text-slate-900">
                    {a.writtenText || '(Em branco)'}
                  </span>
                  {a.feedback && <span className="text-slate-500"> · {a.feedback}</span>}
                </div>
              ))}
          </div>
        )}
    </div>
  );
}
