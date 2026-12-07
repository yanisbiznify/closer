// Vérifie l'isolation multi-comptes sur une base de test (jamais sur la production).
// Usage : DATABASE_URL=postgres://… node scripts/tenancy-check.js
// L'app doit avoir démarré une fois sur cette base (migrations faites).
const assert = require("assert");
const { q, pool, migrateTenancy } = require("../src/db");
const tenancy = require("../src/tenancy");

(async () => {
  await migrateTenancy();
  const sys = (fn) => tenancy.asSystem(fn);
  const ag = (await sys(() => q(`INSERT INTO agencies (name) VALUES ('Agence test isolation') RETURNING id`))).rows[0].id;
  const [a, b] = await sys(async () => [
    (await q(`INSERT INTO accounts (agency_id, name) VALUES ($1, 'A') RETURNING id`, [ag])).rows[0].id,
    (await q(`INSERT INTO accounts (agency_id, name) VALUES ($1, 'B') RETURNING id`, [ag])).rows[0].id,
  ]);
  try {
    const leadA = await tenancy.withAccount(a, async () => (await q(`INSERT INTO leads (company) VALUES ('Lead A') RETURNING id, account_id`)).rows[0]);
    assert.strictEqual(leadA.account_id, a, "account_id doit venir de la session");
    await tenancy.withAccount(b, async () => {
      await q(`INSERT INTO leads (company) VALUES ('Lead B')`);
      const seen = (await q(`SELECT company FROM leads`)).rows.map((r) => r.company);
      assert.deepStrictEqual(seen, ["Lead B"], "le compte B ne doit voir que ses leads");
      const upd = await q(`UPDATE leads SET company='piraté' WHERE id=$1`, [leadA.id]);
      assert.strictEqual(upd.rowCount, 0, "le compte B ne doit pas modifier un lead de A");
      await assert.rejects(q(`INSERT INTO leads (company, account_id) VALUES ('forcé', $1)`, [a]), /row-level security/, "insertion dans un autre compte refusée");
      await q(`INSERT INTO settings (key, value) VALUES ('main', '{"prenom":"B"}') ON CONFLICT (account_id, key) DO UPDATE SET value=EXCLUDED.value`);
    });
    const evs = await sys(() => q(`SELECT DISTINCT account_id FROM automation_events WHERE account_id = ANY($1) ORDER BY 1`, [[a, b]]));
    assert.deepStrictEqual(evs.rows.map((r) => r.account_id), [a, b], "les événements d'automatisation gardent leur compte");
    const settA = await tenancy.withAccount(a, () => q(`SELECT value FROM settings WHERE key='main'`));
    assert.strictEqual(settA.rows.length, 0, "les réglages de B ne fuient pas vers A");
    console.log("Isolation multi-comptes : OK");
  } finally {
    await sys(() => q(`DELETE FROM agencies WHERE id=$1`, [ag]));
    await pool.end();
  }
})().catch((e) => { console.error("ÉCHEC :", e.message); process.exit(1); });
