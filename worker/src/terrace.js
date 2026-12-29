// Plan, geometry and scans must move together. Never include these in public garden shares.
export async function terrace(request, env, garden, headers) {
  const reply = (value, status = 200) => Response.json(value, {
    status, headers: {...headers, 'Cache-Control':'private, no-store'}
  });
  const sql = (query, ...values) => env.DB.prepare(query).bind(...values);
  const known = new URL(request.url).searchParams.get('revision') || '';
  if (known && !/^[a-f0-9-]{36}$/.test(known)) return reply({error:'revision'},400);
  const current = await sql('SELECT revision FROM terraces WHERE garden=? AND part=0',garden).first();
  if (request.method === 'GET') {
    if (!current) return reply({revision:''});
    if (known === current.revision) return reply(current);
    const {results} = await sql('SELECT revision,content FROM terraces WHERE garden=? ORDER BY part',garden).all();
    if (!results.length) return reply({revision:''});
    return reply({revision:results[0].revision,plan:JSON.parse(results.map(r=>r.content).join(''))});
  }
  if ((current?.revision || '') !== known) return reply({error:'conflict'},409);
  if (!current && !await env.CACHE.get(garden)) return reply({error:'garden'},404);
  const max = 12000000;
  if (Number(request.headers.get('content-length')) > max) return reply({error:'size'},413);
  const text = await request.text();
  if (new TextEncoder().encode(text).length > max) return reply({error:'size'},413);
  let p;
  try { p = JSON.parse(text); } catch { return reply({error:'input'},400); }
  if (!Array.isArray(p?.points) || p.points.length > 500 || !Array.isArray(p.walls) ||
      !Number.isFinite(p.w) || !Number.isFinite(p.h) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon))
    return reply({error:'input'},400);
  const revision = crypto.randomUUID();
  const parts = [];
  for (let start=0; start<text.length;) {
    let end = start+400000;
    if (/[\uD800-\uDBFF]/.test(text.charAt(end-1))) end--;
    parts.push(text.slice(start,end));
    start=end;
  }
  // D1 batch is transactional. Only the winner can write the remaining parts.
  const statements = [known
    ? sql('UPDATE terraces SET revision=?,content=? WHERE garden=? AND part=0 AND revision=?',revision,parts[0],garden,known)
    : sql('INSERT OR IGNORE INTO terraces VALUES (?,0,?,?)',garden,revision,parts[0])];
  const won = ' EXISTS(SELECT 1 FROM terraces WHERE garden=? AND part=0 AND revision=?)';
  statements.push(sql('DELETE FROM terraces WHERE garden=? AND part>0 AND'+won,garden,garden,revision));
  for (let i=1;i<parts.length;i++) {
    statements.push(sql('INSERT INTO terraces SELECT ?,?,?,? WHERE'+won,garden,i,revision,parts[i],garden,revision));
  }
  const [result] = await env.DB.batch(statements);
  return result.meta.changes ? reply({revision}) : reply({error:'conflict'},409);
}
