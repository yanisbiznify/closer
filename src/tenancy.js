// Multi-comptes : agences, sous-comptes clients et isolation des données par compte.
//
// Chaque table métier porte une colonne account_id. Postgres filtre lui-même les lignes
// (Row Level Security) d'après le réglage de session app.account_id, posé par db.q() à partir
// du compte de la requête en cours. Une requête qui oublie son filtre ne peut donc jamais
// lire ni modifier les données d'un autre compte, et les INSERT reçoivent account_id par défaut.
//
// Contexte :
//   - withAccount(id, fn) : exécute fn pour ce compte (requêtes HTTP, boucles de fond) ;
//   - asSystem(fn) : exécute fn sans filtre (connexion, console super-admin, migrations) ;
//   - hors contexte : compte par défaut (DEFAULT_ACCOUNT_ID, 1), pour que l'app mono-compte
//     actuelle continue de fonctionner pendant la transition.
const { AsyncLocalStorage } = require("async_hooks");

const store = new AsyncLocalStorage();
const DEFAULT_ACCOUNT_ID = 1;
const ROLE = "closer_tenant";

// Tables globales, jamais filtrées par compte
const GLOBAL_TABLES = new Set(["agencies", "accounts"]);

const withAccount = (accountId, fn) => {
  const id = Number(accountId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Compte invalide");
  return store.run({ accountId: id }, fn);
};
const asSystem = (fn) => store.run({ system: true }, fn);
const current = () => store.getStore() || null;
// Compte effectif des requêtes SQL : null = sans filtre (système)
function effectiveAccount() {
  const c = current();
  if (c && c.system) return null;
  if (c && c.accountId) return c.accountId;
  return DEFAULT_ACCOUNT_ID;
}

/**
 * Migration multi-comptes, idempotente. À lancer après toutes les autres migrations
 * (elle s'applique à toutes les tables existantes du schéma public).
 * q : fonction de requête brute (sans contexte de compte).
 */
async function migrate(q) {
  await q(`
    CREATE TABLE IF NOT EXISTS agencies (
      id            SERIAL PRIMARY KEY,
      name          TEXT NOT NULL,
      plan          TEXT NOT NULL DEFAULT 'agence',
      max_accounts  INTEGER,                          -- plafond de sous-comptes (NULL = illimité)
      status        TEXT NOT NULL DEFAULT 'trialing', -- trialing | active | past_due | canceled
      trial_ends_at TIMESTAMPTZ,
      domain        TEXT UNIQUE,                      -- domaine personnalisé de l'app (ex. app.agence.fr)
      brand         JSONB NOT NULL DEFAULT '{}',      -- nom, logo, couleurs
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id          SERIAL PRIMARY KEY,
      agency_id   INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      is_template BOOLEAN NOT NULL DEFAULT false,     -- sous-compte modèle à dupliquer
      active      BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS accounts_agency_idx ON accounts (agency_id);
    INSERT INTO agencies (id, name, status) VALUES (1, 'Biznify', 'active') ON CONFLICT (id) DO NOTHING;
    INSERT INTO accounts (id, agency_id, name) VALUES (1, 1, 'Biznify') ON CONFLICT (id) DO NOTHING;
    SELECT setval(pg_get_serial_sequence('agencies','id'), GREATEST((SELECT max(id) FROM agencies), 1));
    SELECT setval(pg_get_serial_sequence('accounts','id'), GREATEST((SELECT max(id) FROM accounts), 1));
  `);

  const tables = (await q(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
  )).rows.map((r) => r.tablename).filter((t) => !GLOBAL_TABLES.has(t));

  // 1. Colonne account_id : les lignes existantes vont au compte n°1, les nouvelles prennent le compte de la session
  for (const t of tables) {
    await q(`
      ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS account_id INTEGER NOT NULL DEFAULT ${DEFAULT_ACCOUNT_ID} REFERENCES accounts(id) ON DELETE CASCADE;
      ALTER TABLE "${t}" ALTER COLUMN account_id SET DEFAULT COALESCE(NULLIF(current_setting('app.account_id', true), '')::int, ${DEFAULT_ACCOUNT_ID});
      CREATE INDEX IF NOT EXISTS "${t}_account_idx" ON "${t}" (account_id);
    `);
  }

  // 2. Contraintes d'unicité propres à chaque compte
  await q(`
    DO $m$ BEGIN
      -- réglages : une valeur par (compte, clé)
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settings_pkey'
                 AND array_length(conkey, 1) = 1) THEN
        ALTER TABLE settings DROP CONSTRAINT settings_pkey;
        ALTER TABLE settings ADD CONSTRAINT settings_pkey PRIMARY KEY (account_id, key);
      END IF;
      -- numéros de facture : la numérotation repart de 1 dans chaque compte
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_number_key') THEN
        ALTER TABLE invoices DROP CONSTRAINT invoices_number_key;
      END IF;
    END $m$;
    CREATE UNIQUE INDEX IF NOT EXISTS invoices_account_number ON invoices (account_id, number);
  `);

  // 3. Événements d'automatisation : recopier le compte de la ligne source
  await q(`
    CREATE OR REPLACE FUNCTION closer_ev_account() RETURNS trigger AS $f$
    BEGIN
      IF NEW.lead_id IS NOT NULL THEN
        SELECT account_id INTO NEW.account_id FROM leads WHERE id = NEW.lead_id;
      END IF;
      IF NEW.account_id IS NULL THEN NEW.account_id := ${DEFAULT_ACCOUNT_ID}; END IF;
      RETURN NEW;
    END $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS closer_ev_account ON automation_events;
    CREATE TRIGGER closer_ev_account BEFORE INSERT ON automation_events FOR EACH ROW EXECUTE FUNCTION closer_ev_account();
  `);

  // 4. Row Level Security : un rôle sans privilège de contournement, et une règle par table
  await q(`
    DO $r$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} NOLOGIN;
      END IF;
    END $r$;
    GRANT USAGE ON SCHEMA public TO ${ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE};
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE};
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${ROLE};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${ROLE};
  `).catch((e) => { console.warn("Multi-comptes : rôle", ROLE, "indisponible, isolation par FORCE RLS seulement :", e.message); });
  const me = (await q(`SELECT current_user AS u`)).rows[0].u;
  await q(`GRANT ${ROLE} TO "${me}"`).catch(() => {});
  const roleOk = (await q(`SELECT pg_has_role(current_user, '${ROLE}', 'MEMBER') AS ok FROM pg_roles WHERE rolname = '${ROLE}'`)).rows.some((r) => r.ok);
  for (const t of tables) {
    await q(`
      ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS account_isolation ON "${t}";
      CREATE POLICY account_isolation ON "${t}"
        USING (current_setting('app.bypass', true) = 'on'
               OR account_id = NULLIF(current_setting('app.account_id', true), '')::int)
        WITH CHECK (current_setting('app.bypass', true) = 'on'
               OR account_id = NULLIF(current_setting('app.account_id', true), '')::int);
    `);
  }
  return { tables, roleOk };
}

module.exports = { store, withAccount, asSystem, current, effectiveAccount, migrate, DEFAULT_ACCOUNT_ID, ROLE };
