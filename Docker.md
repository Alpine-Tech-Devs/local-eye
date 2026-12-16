# Docker and Local Supabase Setup

This guide covers running the Little Plans Around Here Supabase stack on macOS with Docker
Desktop. The local stack is separate from the linked Supabase cloud project.

## 1. Start Docker Desktop

Open Docker Desktop from Applications, or run:

```bash
open -a Docker
```

Wait until Docker Desktop reports that the engine is running.

## 2. Make the Docker CLI available

If `docker` is not found in your terminal, add Docker Desktop's CLI directory
to `PATH` for the current terminal:

```bash
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
```

Verify that both the Docker client and server are available:

```bash
docker --version
docker info
```

If `docker info` only shows client information and says it cannot connect to
the Docker API, the Docker Desktop engine may still be starting. Wait and try
again.

To keep this path in future zsh terminals, add the following line to
`~/.zshrc`, then open a new terminal:

```bash
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
```

If Docker Desktop is installed in a different location, adjust the path to
match its CLI installation.

## 3. Start the local Supabase stack

From the repository root, start Supabase:

```bash
supabase start
```

On the first start, Docker downloads the Supabase images, so startup may take a
while. When it finishes, inspect the local URLs and keys:

```bash
supabase status
```

The local API URL is typically `http://127.0.0.1:54321`. Use the values printed
by `supabase status` rather than assuming a key or URL.

## 4. Apply migrations locally

There are two ways to bring the local database up to date with
`supabase/migrations/`. Pick based on whether you want to keep local data.

**Keep existing local data (apply only new migrations):**

```bash
supabase migration list --local   # shows which migrations are not yet applied
supabase migration up --local
```

This leaves every existing row in place and does **not** run seed scripts. To
load `supabase/seed.sql` by hand afterwards:

```bash
supabase db query --local --file supabase/seed.sql
```

**Start over from scratch:**

```bash
supabase db reset
```

**This resets the local Supabase database and removes its existing local data**
before applying migrations and any configured seed scripts. It does not reset
the linked cloud database. Take a backup first (next section) if any local rows
matter to you.

## 4a. Back up and restore local data

Local Supabase data lives only in a Docker volume on your machine. It survives
`supabase stop` / `supabase start`, but is lost on `supabase db reset`,
`supabase stop --no-backup`, or if the Docker volume is removed. Dump it before
any of those.

**Back up (data only):**

```bash
mkdir -p backups
supabase db dump --local --data-only -f "backups/local-data-$(date +%Y%m%d-%H%M%S).sql"
```

`backups/` is gitignored, so dumps never end up in a commit. A dump is a plain
SQL file with one multi-row `INSERT` per table. Sanity-check it and compare
against the live database:

```bash
grep -o 'INSERT INTO "public"."[a-z_]*"' backups/<file>.sql | sort | uniq -c
supabase db query --local "select 'events', count(*) from public.events
  union all select 'series', count(*) from public.recurring_event_series
  union all select 'exceptions', count(*) from public.recurring_event_exceptions
  union all select 'analytics', count(*) from public.analytics_events"
```

To include the schema as well (useful before experimenting with a migration you
might roll back), drop `--data-only`:

```bash
supabase db dump --local -f "backups/local-full-$(date +%Y%m%d-%H%M%S).sql"
```

**Restore a data-only dump**

`supabase db query` only runs a single statement, so it cannot load a dump. Use
the `psql` that ships inside the local Postgres container instead — nothing to
install. The container is named `supabase_db_<project-dir>`
(`supabase_db_local-eye` here; confirm with `docker ps`).

1. Make sure the stack is running and the schema exists (`supabase migration up
   --local`, or `supabase db reset` for an empty database).
2. The target tables must be empty, otherwise you get duplicate-key errors. On a
   fresh `db reset` they are. To restore over existing data, truncate first:

   ```bash
   docker exec -i supabase_db_local-eye psql -U postgres -d postgres -c \
     "truncate public.events, public.recurring_event_series,
      public.recurring_event_exceptions,
      public.rice_public_library_occurrence_source_links,
      public.analytics_events cascade;"
   ```

3. Load the dump:

   ```bash
   docker exec -i supabase_db_local-eye psql -U postgres -d postgres \
     -v ON_ERROR_STOP=1 < backups/local-data-YYYYMMDD-HHMMSS.sql
   ```

4. Re-run the row-count query above and compare with the counts in the backup
   log.

To rehearse a restore without changing anything, wrap it in a transaction that
rolls back:

```bash
{ echo "begin;"; cat backups/local-data-YYYYMMDD-HHMMSS.sql; \
  echo "select count(*) from public.events;"; echo "rollback;"; } \
  | docker exec -i supabase_db_local-eye psql -U postgres -d postgres
```

If you prefer a host `psql` (`brew install libpq`), the connection string is the
`DB_URL` from `supabase status`:
`postgresql://postgres:postgres@127.0.0.1:54322/postgres`.

**Restore a full dump** (schema + data) only into a fresh database: run
`supabase db reset`, then the same `docker exec … psql` command without
`-v ON_ERROR_STOP=1`, since recreating objects the migrations already created
produces harmless "already exists" errors.

**Backup log**

| Date | File | Contents | Taken before |
|---|---|---|---|
| 2026-12-11 | `backups/local-data-20261211-133338.sql` | 63 events, 15 series, 14 exceptions, 11 analytics rows | applying `20261204020000_create_ingestion_sources.sql` |

## 5. Point the app at local Supabase

Set these variables in `.env.development.local` using the local values printed
by `supabase status`:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-local-publishable-or-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-local-service-role-key
```

The app also accepts the legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` variable in
place of `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Use the local publishable/anon
key for browser access and keep the service-role key server-only. Never add
`NEXT_PUBLIC_` to the service-role key, commit real keys, or share them.

Restart `pnpm dev` after changing environment variables. Next.js reads
`.env.development.local` in development.

## 6. Stop the local stack

When finished, stop the Supabase containers with:

```bash
supabase stop
```

This stops the local services without removing the project's local database
volume. To remove local Supabase data too, use the CLI's `--no-backup` option
only when you intentionally want to discard it (take a dump first — see
section 4a):

```bash
supabase stop --no-backup
```

## Troubleshooting

- **`docker: command not found`:** Add Docker Desktop's CLI directory to
  `PATH` as described above, then open a new terminal if you changed `~/.zshrc`.
- **Cannot connect to the Docker API:** Start Docker Desktop and wait for its
  engine to become ready; verify with `docker info`.
- **`supabase start` cannot find Docker:** Check that `docker --version` and
  `docker info` both work in the same terminal where you run the Supabase CLI.
- **The app still connects to the cloud project:** Check that
  `.env.development.local` contains the local values from `supabase status`,
  then restart the Next.js dev server.
- **Port conflicts:** Check `supabase/config.toml` for the configured local
  ports, stop any conflicting services, or change the Supabase port settings
  before starting the stack again.
- **`cannot insert multiple commands into a prepared statement`:** You passed
  a multi-statement file to `supabase db query`. It only runs one statement;
  use the `docker exec … psql` approach from section 4a for dumps and scripts.
- **`duplicate key value violates unique constraint` during a restore:** The
  target tables are not empty. Truncate them first or restore into a freshly
  reset database (section 4a).
