import { type ReactNode } from "react";

/** Минимальный markdown-рендерер (зеркало mdToHtml панели): заголовки, bold,
 *  списки, таблицы, инлайн-код. Без внешних зависимостей. */
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={`${keyBase}-b${k++}`} className="text-white">{t.slice(2, -2)}</strong>);
    else if (t.startsWith("*")) out.push(<em key={`${keyBase}-i${k++}`}>{t.slice(1, -1)}</em>);
    else out.push(<code key={`${keyBase}-c${k++}`} className="px-1 rounded bg-white/10 text-[#7dd3fc] text-[0.9em]">{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Md({ text }: { text: string }) {
  const lines = String(text || "").split("\n");
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let table: string[][] = [];
  let k = 0;

  const flushList = () => {
    if (!list.length) return;
    blocks.push(
      <ul key={`l${k++}`} className="list-disc pl-5 my-1 space-y-0.5">
        {list.map((x, i) => <li key={i}>{inline(x, `li${k}-${i}`)}</li>)}
      </ul>
    );
    list = [];
  };
  const flushTable = () => {
    if (!table.length) return;
    const [head, ...rows] = table;
    blocks.push(
      <div key={`t${k++}`} className="overflow-x-auto my-2">
        <table className="w-full text-xs border-collapse">
          {head && (
            <thead>
              <tr>{head.map((c, i) => <th key={i} className="border border-white/15 px-2 py-1 text-left text-white/80">{inline(c, `th${k}-${i}`)}</th>)}</tr>
            </thead>
          )}
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border border-white/10 px-2 py-1 align-top">{inline(c, `td${k}-${ri}-${ci}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    table = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*[-*]\s+/.test(line)) { flushTable(); list.push(line.replace(/^\s*[-*]\s+/, "")); continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && !/^\s*\|[\s\-|]+\|\s*$/.test(line)) { flushList(); table.push(line.replace(/^\s*\||\|\s*$/g, "").split("|").map((c) => c.trim())); continue; }
    flushList();
    flushTable();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const lvl = h[1].length;
      const cls = lvl <= 1 ? "text-xl font-bold mt-4 mb-1" : lvl === 2 ? "text-lg font-bold mt-4 mb-1" : "text-base font-semibold mt-3 mb-1";
      const Tag = (lvl <= 1 ? "h2" : lvl === 2 ? "h3" : "h4") as "h2";
      blocks.push(<Tag key={`h${k++}`} className={cls}>{inline(h[2], `h${k}`)}</Tag>);
    } else if (line.trim()) {
      blocks.push(<p key={`p${k++}`} className="my-1 leading-relaxed">{inline(line, `p${k}`)}</p>);
    } else {
      blocks.push(<div key={`s${k++}`} className="h-2" />);
    }
  }
  flushList();
  flushTable();
  return <div className="text-sm text-white/75">{blocks}</div>;
}
