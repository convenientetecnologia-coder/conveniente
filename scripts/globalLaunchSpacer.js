'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

// A worker-local mutex cannot protect a server with several shards. The DB
// contains a single lease and a transient FIFO. No profile data is stored.
function create({
  file = path.resolve(__dirname, '../dados/global-launch-spacer.sqlite'),
  clock = Date.now, random = Math.random, wait = sleep, busy = require('./chromeLoadGuard').busy,
  isAlive = pid => { try { process.kill(pid,0); return true; } catch(e) { return e.code !== 'ESRCH'; } }
} = {}) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const db = new (require('better-sqlite3'))(file, { timeout: 5000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS launch_state (
      id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, pid INTEGER, account TEXT, until_ms INTEGER
    );
    INSERT OR IGNORE INTO launch_state(id,until_ms) VALUES(1,0);
    CREATE TABLE IF NOT EXISTS waiting (
      ticket INTEGER PRIMARY KEY, owner TEXT UNIQUE NOT NULL, heartbeat INTEGER NOT NULL
    );
  `);
  const row = db.prepare('SELECT * FROM launch_state WHERE id=1');
  const first = db.prepare('SELECT owner FROM waiting ORDER BY ticket LIMIT 1');
  const add = db.prepare('INSERT INTO waiting(owner,heartbeat) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET heartbeat=excluded.heartbeat');
  const sweep = db.prepare('DELETE FROM waiting WHERE heartbeat < ?');
  const remove = db.prepare('DELETE FROM waiting WHERE owner=?');
  const start = db.prepare('UPDATE launch_state SET owner=?, pid=?, account=?, until_ms=? WHERE id=1');
  const finish = db.prepare('UPDATE launch_state SET owner=NULL,pid=NULL,until_ms=? WHERE id=1 AND owner=?');
  const claim = db.transaction((token,account,underPressure) => {
    const now = clock();
    sweep.run(now - 30000);
    add.run(token, now);
    if (first.get().owner !== token) return 1000;
    const prev = row.get();
    if (prev.owner && prev.until_ms > now && isAlive(prev.pid)) return 500;
    if (prev.owner) {
      // A worker died during startup. Wait a full safety interval from discovery.
      finish.run(now+14000, prev.owner);
      return 1000;
    }
    if (prev.account !== account && prev.until_ms > now) return Math.min(prev.until_ms - now,1000);
    if (underPressure) return 2000;
    remove.run(token);
    start.run(token, process.pid, account, now + 150000);
    return 0;
  });
  async function run(account, launch, { signal } = {}) {
    if (!account || typeof launch !== 'function') throw Error('launch_request_invalid');
    const token = randomUUID();
    let acquired = false, heldMs = 0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const delay = claim.immediate(token, account, heldMs < 20000 && busy());
        // Only charge time when this request is at the front and otherwise ready.
        if (delay === 2000) heldMs += delay;
        if (!delay) { acquired = true; break; }
        await wait(delay, undefined, {signal});
      }
      return await launch();
    } finally {
      if (acquired) {
        const gap = 4000 + Math.min(10000, Math.floor(random()*10001));
        finish.run(clock()+gap,token);
      } else remove.run(token);
    }
  }
  return {run,close:()=>db.close()};
}

let shared;
module.exports={create,run:(...args)=>(shared ||= create()).run(...args)};
