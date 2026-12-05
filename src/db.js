import pg from 'pg'
import { config } from './config.js'
import { log } from './logger.js'

let pool = null

/**
 * Everything the app persists lives in Postgres: accounts, sign-in tokens,
 * bot metadata, bot settings, WhatsApp credentials, announcements, invoices,
 * system settings and the event log.
 */
export function db() {
  if (!pool) throw new Error('Database is not initialised. Call initDb() first.')
  return pool
}

export const query = (text, params) => db().query(text, params)

const SCHEMA = `
create table if not exists users (
  id            text primary key,
  username      text not null,
  email         text not null default '',
  salt          text not null,
  hash          text not null,
  role          text not null default 'user',
  plan          text not null default 'free',
  suspended     boolean not null default false,
  created_at    bigint not null,
  last_login_at bigint,
  reset_hash    text,
  reset_expires bigint
);
create unique index if not exists users_username_lower on users (lower(username));

create table if not exists auth_sessions (
  token_hash text primary key,
  user_id    text not null references users(id) on delete cascade,
  expires_at bigint not null
);
create index if not exists auth_sessions_user on auth_sessions (user_id);

create table if not exists bots (
  id         text primary key,
  owner_id   text references users(id) on delete cascade,
  name       text not null,
  phone      text not null,
  created_at bigint not null
);
create unique index if not exists bots_owner_phone on bots (owner_id, phone);
alter table bots add column if not exists last_seen_at bigint;
alter table bots add column if not exists last_msg_id text;
alter table bots add column if not exists last_msg_jid text;
alter table bots add column if not exists link_mode text not null default 'code';
create index if not exists bots_owner on bots (owner_id);

create table if not exists bot_settings (
  bot_id text primary key references bots(id) on delete cascade,
  data   jsonb not null default '{}'::jsonb
);

create table if not exists wa_auth (
  bot_id text not null references bots(id) on delete cascade,
  key    text not null,
  value  jsonb not null,
  primary key (bot_id, key)
);

create table if not exists events (
  id         text primary key,
  at         bigint not null,
  type       text not null,
  level      text not null default 'info',
  message    text not null,
  session_id text,
  user_id    text
);
create index if not exists events_at on events (at desc);
create index if not exists events_session on events (session_id);

create table if not exists announcements (
  id         text primary key,
  title      text not null,
  body       text not null,
  level      text not null default 'info',
  active     boolean not null default true,
  created_at bigint not null,
  author     text
);

create table if not exists payments (
  id         text primary key,
  user_id    text references users(id) on delete set null,
  username   text,
  plan       text not null,
  amount     numeric not null default 0,
  currency   text not null default 'USD',
  status     text not null default 'pending',
  created_at bigint not null,
  settled_at bigint
);

create table if not exists system_settings (
  key   text primary key,
  value jsonb not null
);
`

export async function initDb() {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is required — accounts, bots and WhatsApp sessions are stored in Postgres.')
  }

  pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: Number(process.env.PG_POOL_MAX || 6),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  })

  pool.on('error', (err) => log('postgres pool error:', err?.message || err))

  const started = Date.now()
  await pool.query('select 1')
  await pool.query(SCHEMA)
  log(`postgres ready in ${Date.now() - started} ms`)
  return pool
}

export async function closeDb() {
  await pool?.end().catch(() => {})
  pool = null
}
