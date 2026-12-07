const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'rota.db'));

// Enable WAL mode for better concurrent access
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// -----------------------------------------
// Schema
// -----------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS pay_rates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    effective_date TEXT NOT NULL,
    hourly_rate REAL NOT NULL,
    contracted_hours_per_week REAL NOT NULL,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    break_scheduled_minutes INTEGER DEFAULT 30,
    break_taken TEXT DEFAULT 'full',
    break_taken_minutes INTEGER DEFAULT 30,
    distance_miles REAL DEFAULT 3.6,
    hourly_rate REAL,
    hours_worked REAL,
    calculated_pay REAL,
    completed INTEGER DEFAULT 0,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS payslips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL UNIQUE,
    payment_date TEXT,
    basic_pay REAL DEFAULT 0,
    arrears_pay REAL DEFAULT 0,
    additional_hours_qty REAL DEFAULT 0,
    additional_hours_pay REAL DEFAULT 0,
    other_payments REAL DEFAULT 0,
    total_gross REAL DEFAULT 0,
    total_deductions REAL DEFAULT 0,
    net_payment REAL DEFAULT 0,
    tax_paid REAL DEFAULT 0,
    ni_employee REAL DEFAULT 0,
    ni_employer REAL DEFAULT 0,
    gross_ytd REAL DEFAULT 0,
    taxable_ytd REAL DEFAULT 0,
    tax_ytd REAL DEFAULT 0,
    ni_able_ytd REAL DEFAULT 0,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// -----------------------------------------
// Leave entries table
// -----------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS leave_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    days_taken REAL NOT NULL,
    leave_type TEXT NOT NULL DEFAULT 'annual',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// Migrations -- new tables
db.exec(`
  CREATE TABLE IF NOT EXISTS calendar_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
`);

// Working-with tables
db.exec(`
  CREATE TABLE IF NOT EXISTS colleagues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS colleague_shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    colleague_id INTEGER NOT NULL REFERENCES colleagues(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(colleague_id, date, start_time)
  );

  CREATE INDEX IF NOT EXISTS idx_colleague_shifts_date ON colleague_shifts(date);
  CREATE INDEX IF NOT EXISTS idx_colleague_shifts_colleague ON colleague_shifts(colleague_id);
`);

// The Ollama/LM Studio local-OCR job queue was removed (Gemini covers AI screenshot
// import instead) — these tables held full-resolution screenshot blobs that were
// never cleared after a job finished, and had grown to ~234MB. Drop them once and
// reclaim the space with a one-time VACUUM; this only ever runs once, since the
// tables won't exist on the next startup.
const hadOcrTables = db.prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND name='ocr_jobs'"
).get();
if (hadOcrTables) {
  db.exec('DROP TABLE IF EXISTS ocr_job_files');
  db.exec('DROP TABLE IF EXISTS ocr_jobs');
  try { db.exec('VACUUM'); } catch (_) { /* best-effort */ }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS photo_folders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS photo_files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id   INTEGER NOT NULL REFERENCES photo_folders(id) ON DELETE CASCADE,
    filename    TEXT NOT NULL,
    mime_type   TEXT NOT NULL DEFAULT 'image/jpeg',
    file_path   TEXT NOT NULL DEFAULT '',
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// Migrate old blob-based table if it exists -- drop image_blob, add file_path
try { db.exec('ALTER TABLE photo_files ADD COLUMN file_path TEXT NOT NULL DEFAULT ""'); } catch(_) {}
try { db.exec('ALTER TABLE photo_files DROP COLUMN image_blob'); } catch(_) {}
// week_start_date: ISO date (Monday) of the rota week this screenshot covers, when
// known — set automatically for AI-imported/AI-renamed screenshots, NULL for anything
// else. Lets the folder be sorted chronologically by week rather than upload time,
// since a DD.MM.YYYY filename doesn't sort correctly as plain text.
try { db.exec('ALTER TABLE photo_files ADD COLUMN week_start_date TEXT'); } catch(_) {}

// Screenshot auto-import queue — phone uploads used to run upload+Gemini+import
// as one HTTP request, which failed ("Failed to fetch") whenever a slow Gemini
// call outlasted a flaky mobile connection or the tab got backgrounded
// mid-upload. Now the phone only does the fast, reliable part (save the raw
// file); a server-side loop processes it afterwards, independent of any one
// device staying connected. queued_for_import distinguishes these rows from
// ordinary Photo Library uploads, which must never be auto-processed.
const screenshotQueueMigrations = [
  'ALTER TABLE photo_files ADD COLUMN queued_for_import INTEGER DEFAULT 0',
  'ALTER TABLE photo_files ADD COLUMN processed_at TEXT',
  'ALTER TABLE photo_files ADD COLUMN process_error TEXT',
  'ALTER TABLE photo_files ADD COLUMN process_attempts INTEGER DEFAULT 0',
  'ALTER TABLE photo_files ADD COLUMN import_batch_id INTEGER',
];
screenshotQueueMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// AI-rename queue — "Auto-rename with AI on upload" used to loop a Gemini call
// per file synchronously in the same upload request, same reliability problem
// as the import queue above (and the same fix): the upload just flags rows for
// renaming, and a server-side loop does the actual Gemini read + rename
// afterwards. Kept separate from the import-queue columns above since a photo
// can only ever be in one of the two queues, never both.
const renameQueueMigrations = [
  'ALTER TABLE photo_files ADD COLUMN queued_for_rename INTEGER DEFAULT 0',
  'ALTER TABLE photo_files ADD COLUMN rename_processed_at TEXT',
  'ALTER TABLE photo_files ADD COLUMN rename_error TEXT',
  'ALTER TABLE photo_files ADD COLUMN rename_attempts INTEGER DEFAULT 0',
];
renameQueueMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Payslip documents — the original PDFs (or photos) of payslips, kept as a safe
// copy and nothing more: nothing reads them, and no figure on the Payslips page
// comes from them. Same split as the photo library: metadata here, the file
// itself on disk under DATA_DIR/payslip-files, so the database stays small.
db.exec(`
  CREATE TABLE IF NOT EXISTS payslip_files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    month       TEXT NOT NULL,                              -- YYYY-MM the document belongs to
    filename    TEXT NOT NULL,                              -- name as uploaded, shown in the list
    mime_type   TEXT NOT NULL DEFAULT 'application/pdf',
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    file_path   TEXT NOT NULL,
    notes       TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_payslip_files_month ON payslip_files(month);
`);

// Clock in/out — date is NOT unique: split-shift days get one row per shift
// (clock in -> clock out -> clock in again -> clock out), all sharing the date.
db.exec(`
  CREATE TABLE IF NOT EXISTS clock_entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    date        TEXT NOT NULL,
    clocked_in  TEXT,
    clocked_out TEXT,
    note        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_clock_entries_date ON clock_entries(date)');

// Older DBs still have the original UNIQUE(date) constraint, which SQLite can't
// ALTER away -- rebuild the table without it, keeping every existing row.
{
  const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='clock_entries'").get();
  if (existing && /UNIQUE/i.test(existing.sql)) {
    db.exec(`
      ALTER TABLE clock_entries RENAME TO clock_entries_old;
      CREATE TABLE clock_entries (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        date        TEXT NOT NULL,
        clocked_in  TEXT,
        clocked_out TEXT,
        note        TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO clock_entries (id, date, clocked_in, clocked_out, note, created_at)
        SELECT id, date, clocked_in, clocked_out, note, created_at FROM clock_entries_old;
      DROP TABLE clock_entries_old;
      CREATE INDEX IF NOT EXISTS idx_clock_entries_date ON clock_entries(date);
    `);
  }
}

// Delivery schedules — history of which days deliveries happen, and at what time.
// Each row is "from this date onwards, deliveries land on these weekdays, each at
// its own time"; the newest row whose effective_from has been reached wins. Keeping
// the history means past shifts are still judged against the schedule that was
// actually in force back then, not today's.
//   days          '3,5'                       — which weekdays (0=Sun … 6=Sat)
//   day_times     '{"3":"06:00","5":"18:00"}' — that day's time, where set
//   delivery_time '18:00'                     — fallback for a day with no entry
db.exec(`
  CREATE TABLE IF NOT EXISTS delivery_schedules (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    effective_from TEXT NOT NULL,
    days          TEXT NOT NULL,
    delivery_time TEXT NOT NULL DEFAULT '18:00',
    day_times     TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// Delivery-schedule migrations. Rows created before the time column existed were
// written when the delivery hour was a hardcoded constant, so they carry no time
// of their own — they get the current 18:00 target as their backfill.
const delivScheduleMigrations = [
  "ALTER TABLE delivery_schedules ADD COLUMN delivery_time TEXT NOT NULL DEFAULT '18:00'",
  // Per-day times. NULL means "every day in this row uses delivery_time", which
  // is exactly what a row written before this column meant.
  "ALTER TABLE delivery_schedules ADD COLUMN day_times TEXT",
];
delivScheduleMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Colleague-shifts migrations
const colShiftMigrations = [
  "ALTER TABLE colleague_shifts ADD COLUMN shift_type TEXT DEFAULT 'shift'",
  "ALTER TABLE colleague_shifts ADD COLUMN import_source TEXT",
  // store: NULL/empty = colleague's home store (yours). Any other value means this
  // shift is at a different store, so it's excluded from "working with" / coverage
  // and shown distinctly in the team calendar.
  "ALTER TABLE colleague_shifts ADD COLUMN store TEXT",
  // import_batch_id: which import run inserted this row (NULL for rows added before
  // batch tracking existed, or added by hand). Lets a whole import be undone as a unit.
  "ALTER TABLE colleague_shifts ADD COLUMN import_batch_id INTEGER",
];

// Import batches — one row per team-shift import run (screenshot OCR/Gemini/Ollama,
// JSON paste, bulk API import), so a bad import can be undone as a single action
// instead of hunting through individual rows.
db.exec(`
  CREATE TABLE IF NOT EXISTS import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    note TEXT,
    inserted_count INTEGER DEFAULT 0,
    undone_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// Pending conflict review — a screenshot import can hit shift conflicts the
// person uploading can't easily resolve on a small phone screen. These columns
// park the raw conflict list + the original schedule JSON against the batch so
// a second device (e.g. a desktop) can review and resolve them later via
// GET/POST /colleagues/import-batches/:id/conflicts (resolve-conflicts).
const importBatchReviewMigrations = [
  'ALTER TABLE import_batches ADD COLUMN pending_conflicts TEXT',
  'ALTER TABLE import_batches ADD COLUMN pending_schedule_data TEXT',
  // What the run found (unknown names, warnings, counts) and the schedule it
  // read, so a background import can report back and be re-run later.
  'ALTER TABLE import_batches ADD COLUMN summary TEXT',
  'ALTER TABLE import_batches ADD COLUMN schedule_data TEXT',
];
importBatchReviewMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Colleagues migrations -- start_date
const colleagueStartDateMigration = ["ALTER TABLE colleagues ADD COLUMN start_date TEXT"];
colleagueStartDateMigration.forEach(sql => { try { db.exec(sql); } catch (_) {} });
colShiftMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Colleagues migrations
const colleagueMigrations = [
  'ALTER TABLE colleagues ADD COLUMN sort_order INTEGER DEFAULT 0',
  'ALTER TABLE colleagues ADD COLUMN birthday TEXT',
  'ALTER TABLE colleagues ADD COLUMN contract_hours REAL DEFAULT 0',
  'ALTER TABLE colleagues ADD COLUMN left_date TEXT',
];
colleagueMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Names the team-rota import should resolve without guessing: an alias points a
// spelling it keeps meeting ("Tom Hatch") at an existing colleague, and a row
// with ignored = 1 (and no colleague) means "skip this name" — e.g. you.
// alias is stored normalised (lower-case, letters/digits/spaces only).
db.exec(`
  CREATE TABLE IF NOT EXISTS import_name_aliases (
    alias TEXT PRIMARY KEY,
    colleague_id INTEGER REFERENCES colleagues(id) ON DELETE CASCADE,
    ignored INTEGER NOT NULL DEFAULT 0
  );
`);

// -----------------------------------------
// V2.0 Phase 1.1 -- Team pay profiles
// pay_type: 'hourly' | 'salaried'. Hourly staff use hourly_rate + contract_hours
// (contract_hours already exists above). Salaried staff use annual_salary +
// nominal_weekly_hours, from which effective_hourly_rate is derived (never
// stored -- always computed so a salary change or hours change stays in sync).
// -----------------------------------------
const payProfileMigrations = [
  "ALTER TABLE colleagues ADD COLUMN pay_type TEXT DEFAULT 'hourly'",
  'ALTER TABLE colleagues ADD COLUMN hourly_rate REAL',
  'ALTER TABLE colleagues ADD COLUMN annual_salary REAL',
  'ALTER TABLE colleagues ADD COLUMN nominal_weekly_hours REAL',
];
payProfileMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// -----------------------------------------
// V2.0 Phase 1.2 -- Colleague synergy & preference system
// tags: JSON-encoded array of strings, e.g. ["Fast on Tills","Closing Pro"]
// synergy_rating: -2 (difficult) .. +2 (dream teammate), 0 = neutral
// notes: private free-text notes about that colleague
// -----------------------------------------
const synergyMigrations = [
  "ALTER TABLE colleagues ADD COLUMN tags TEXT DEFAULT '[]'",
  'ALTER TABLE colleagues ADD COLUMN synergy_rating INTEGER DEFAULT 0',
  'ALTER TABLE colleagues ADD COLUMN notes TEXT',
];
synergyMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// -----------------------------------------
// V2.0 Phase 3 -- Job tier, for the Pay Distribution donut chart
// One of 'management' | 'supervisor' | 'floor_staff' (default).
// v4.24.0 replaces those three with the four real roles below; the column name
// is kept so nothing that already reads job_tier has to change.
// -----------------------------------------
try { db.exec("ALTER TABLE colleagues ADD COLUMN job_tier TEXT DEFAULT 'floor_staff'"); } catch (_) { /* already exists */ }

// -----------------------------------------
// v4.24.0 -- Roles and role pay
//
// Pay used to be set per person, which meant giving fourteen people the same
// number by hand and doing it again on every rise. It's a property of the
// ROLE: every store assistant is on the same hourly rate, both managers on
// the same salary. So the rate lives on the role, dated the same way as your
// own pay_rates so past shifts keep costing what they actually cost, and a
// colleague only carries a figure of their own when they're genuinely an
// exception (pay_override).
// -----------------------------------------
const ROLES = ['bm', 'am', 'duty', 'assistant'];
const ROLE_LABELS = {
  bm:        'Branch Manager',
  am:        'Assistant Manager',
  duty:      'Duty Manager',
  assistant: 'Store Assistant',
};
// Managers are salaried, the shop floor is hourly. This is the default a new
// role rate starts on, not a restriction — the pay type is editable per row.
const ROLE_DEFAULT_PAY_TYPE = { bm: 'salaried', am: 'salaried', duty: 'hourly', assistant: 'hourly' };

db.exec(`
  CREATE TABLE IF NOT EXISTS role_pay (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    effective_date TEXT NOT NULL,
    pay_type TEXT NOT NULL DEFAULT 'hourly',
    hourly_rate REAL,
    annual_salary REAL,
    nominal_weekly_hours REAL,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(role, effective_date)
  );
`);

try { db.exec('ALTER TABLE colleagues ADD COLUMN pay_override INTEGER DEFAULT 0'); } catch (_) { /* already exists */ }

// One-off: fold the old three tiers into the four roles. 'supervisor' is the
// duty manager and 'floor_staff' the store assistant. 'management' covered
// both BM and AM, and nothing in the data says which is which, so they all
// land on AM — there is only one branch manager and it's a one-click fix,
// whereas guessing would silently mis-cost whoever it picked.
const TIER_TO_ROLE = { supervisor: 'duty', floor_staff: 'assistant', management: 'am' };
for (const [tier, role] of Object.entries(TIER_TO_ROLE)) {
  db.prepare('UPDATE colleagues SET job_tier = ? WHERE job_tier = ?').run(role, tier);
}

// Seed each role's opening rate from whatever its people are already on, so
// switching to role pay changes nobody's numbers on day one. The most common
// value wins — an outlier is exactly what pay_override is for, and it gets
// set below. Only ever runs while role_pay is empty.
if (!db.prepare('SELECT COUNT(*) AS c FROM role_pay').get().c) {
  const seedDate = '1970-01-01';   // before any shift, so it applies to all history
  const insertRate = db.prepare(`
    INSERT INTO role_pay (role, effective_date, pay_type, hourly_rate, annual_salary, nominal_weekly_hours, notes)
    VALUES (?, ?, ?, ?, ?, ?, 'Carried over from per-person pay')
  `);
  for (const role of ROLES) {
    const people = db.prepare('SELECT * FROM colleagues WHERE job_tier = ?').all(role);
    const payType = ROLE_DEFAULT_PAY_TYPE[role];
    // Modal non-null value for whichever field this pay type uses.
    const field = payType === 'salaried' ? 'annual_salary' : 'hourly_rate';
    const counts = new Map();
    for (const p of people) {
      if (p[field] == null) continue;
      counts.set(p[field], (counts.get(p[field]) || 0) + 1);
    }
    const modal = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const hoursCounts = new Map();
    for (const p of people) {
      if (p.nominal_weekly_hours == null) continue;
      hoursCounts.set(p.nominal_weekly_hours, (hoursCounts.get(p.nominal_weekly_hours) || 0) + 1);
    }
    const modalHours = [...hoursCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 37.5;

    insertRate.run(
      role, seedDate, payType,
      payType === 'hourly' ? modal : null,
      payType === 'salaried' ? modal : null,
      payType === 'salaried' ? modalHours : null
    );

    // Anyone not on the modal figure keeps their own, flagged as an exception.
    if (modal != null) {
      db.prepare(
        `UPDATE colleagues SET pay_override = 1
         WHERE job_tier = ? AND ${field} IS NOT NULL AND ${field} != ?`
      ).run(role, modal);
    }
  }
}

/** The role's pay row in force on a given date, or null. */
function rolePayForDate(role, date) {
  if (!role) return null;
  return db.prepare(`
    SELECT * FROM role_pay
    WHERE role = ? AND effective_date <= ?
    ORDER BY effective_date DESC
    LIMIT 1
  `).get(role, date) || null;
}

// -----------------------------------------
// Colleague contract-hours history
//
// Contract hours used to be a single mutable number on the colleague, so
// bumping someone's hours for the future silently re-priced every past
// week's overtime/leave maths too. This dates it the same way pay already
// is above: a change applies FROM a date, and the newest entry on or before
// the date in question wins. colleagues.contract_hours stays as a
// denormalized "today" cache — kept in sync whenever a history row is
// added or removed — so anything that hasn't been switched to the dated
// lookup still works, but it's written FROM the history now, not the other
// way round.
// -----------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS colleague_contract_hours (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    colleague_id INTEGER NOT NULL REFERENCES colleagues(id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    contract_hours REAL NOT NULL,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(colleague_id, effective_date)
  );
  CREATE INDEX IF NOT EXISTS idx_cch_colleague ON colleague_contract_hours(colleague_id);
`);

// Seed one opening entry per colleague from whatever they're already on, so
// switching to dated history changes nobody's numbers on day one. Only ever
// runs while the table is empty.
if (!db.prepare('SELECT COUNT(*) AS c FROM colleague_contract_hours').get().c) {
  const insertHours = db.prepare(`
    INSERT INTO colleague_contract_hours (colleague_id, effective_date, contract_hours, notes)
    VALUES (?, ?, ?, 'Carried over from the old single contract-hours field')
  `);
  const seedColleagues = db.prepare('SELECT id, contract_hours, start_date FROM colleagues').all();
  for (const c of seedColleagues) {
    insertHours.run(c.id, c.start_date || '1970-01-01', c.contract_hours || 0);
  }
}

/** The colleague's contract hours in force on a given date. Falls back to
 *  the static column when no history row exists yet (e.g. a colleague
 *  added between deploys, before the seed above has run for them). */
function contractHoursForColleagueOnDate(colleagueId, date) {
  const row = db.prepare(`
    SELECT contract_hours FROM colleague_contract_hours
    WHERE colleague_id = ? AND effective_date <= ?
    ORDER BY effective_date DESC
    LIMIT 1
  `).get(colleagueId, date);
  if (row) return row.contract_hours;
  const c = db.prepare('SELECT contract_hours FROM colleagues WHERE id = ?').get(colleagueId);
  return c ? (c.contract_hours || 0) : 0;
}

// Migrations -- add new shift / payslip columns (safe to re-run)
const shiftMigrations = [
  'ALTER TABLE shifts ADD COLUMN is_bank_holiday INTEGER DEFAULT 0',
  'ALTER TABLE shifts ADD COLUMN hours_paid REAL',
  // Google Calendar sync: remembers the event id created for this shift
  'ALTER TABLE shifts ADD COLUMN google_event_id TEXT',
  // Break set by hand and not to be second-guessed. The policy thresholds in
  // autoBreakMinutes are the usual case, not the only one — a manager can drop
  // the break so you go home earlier — and anything that "corrects" a break back
  // to policy silently changes that shift's paid hours and the week's total.
  'ALTER TABLE shifts ADD COLUMN break_locked INTEGER DEFAULT 0',
  // Rostered but not worked, and why. NULL is the normal case. 'sick' is a day
  // you were contracted for and paid for — payroll docks the basic by working
  // day and hands it straight back as company sick pay plus SSP, netting to
  // zero — so the hours still count towards the contract, but they are not
  // hours worked and must not be counted as such. Stored on the shift rather
  // than as a leave entry because that is how it comes in: a real rostered
  // shift that then didn't happen.
  'ALTER TABLE shifts ADD COLUMN absence_type TEXT',
];
shiftMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Audit log migrations -- user-editable note + "wasn't told" flag
const auditMigrations = [
  'ALTER TABLE shift_audit_log ADD COLUMN user_note TEXT',
  'ALTER TABLE shift_audit_log ADD COLUMN not_notified INTEGER DEFAULT 0',
];
auditMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});

// Leave: add hours_taken column, migrate existing days to hours (using 7.4 h/day default)
const leaveMigrations = [
  'ALTER TABLE leave_entries ADD COLUMN hours_taken REAL',
];
leaveMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* already exists */ }
});
// Back-fill hours_taken from days_taken for any rows that predate this migration
db.exec(`UPDATE leave_entries SET hours_taken = ROUND(days_taken * 7.4, 2) WHERE hours_taken IS NULL`);

// -----------------------------------------
// Unique index on shifts(date, start_time, end_time)
// Without this, INSERT OR IGNORE never deduplicates -- every import creates fresh rows.
// First remove any exact duplicates (keep lowest id), then create the index.
// -----------------------------------------
try {
  // Remove duplicates -- keep the row with the lowest id for each (date, start_time, end_time) triple
  db.exec(`
    DELETE FROM shifts
    WHERE id NOT IN (
      SELECT MIN(id)
      FROM shifts
      GROUP BY date, start_time, end_time
    )
  `);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_shifts_unique_date_times ON shifts(date, start_time, end_time)`);
} catch (_) { /* index already exists */ }

const payslipMigrations = [
  'ALTER TABLE payslips ADD COLUMN addt_hours_prev_qty REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN addt_hours_prev_amount REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN annual_leave_adj_curr REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN annual_leave_adj_prev REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN bank_hol_curr_qty REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN bank_hol_curr_amount REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN bank_hol_prev_qty REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN bank_hol_prev_amount REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN company_sick_pay REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN company_sick_pay_is_prev INTEGER DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN sip_contribution REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN sharesave_amount REAL DEFAULT 0',
  'ALTER TABLE payslips ADD COLUMN sharesave_description TEXT',
  'ALTER TABLE payslips ADD COLUMN other_pay_description TEXT',
];
payslipMigrations.forEach(sql => {
  try { db.exec(sql); } catch (_) { /* column already exists -- safe to ignore */ }
});


// -----------------------------------------
// Shift audit log
// -----------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS shift_audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id    INTEGER,
    action      TEXT NOT NULL,
    changed_fields TEXT,
    old_values  TEXT,
    new_values  TEXT,
    source      TEXT NOT NULL DEFAULT 'manual',
    note        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_audit_shift_id ON shift_audit_log(shift_id);
  CREATE INDEX IF NOT EXISTS idx_audit_created  ON shift_audit_log(created_at);
`);

// -----------------------------------------
// Tax refunds
// -----------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS tax_refunds (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tax_year   TEXT NOT NULL,
    amount     REAL NOT NULL,
    date       TEXT,
    notes      TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Seed leave-related settings defaults
const leaveSettings = [
  ['annual_leave_entitlement', '28'],
  ['annual_leave_hours', ''],
  ['leave_year_start', '04-01'],
  ['hours_per_day', '7.4'],
  ['job_start_date', '2024-01-01'],
];
const upsertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
leaveSettings.forEach(([k, v]) => upsertSetting.run(k, v));
upsertSetting.run('user_dob', '');

// -----------------------------------------
// Performance indexes (added 2026-07-13). shifts.date is filtered in nearly every
// query; leave_entries is range-scanned by the calendar/insights. calendar_notes,
// clock_entries and payslips already have UNIQUE (auto-indexed) key columns.
// -----------------------------------------
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_shifts_date ON shifts(date);
  CREATE INDEX IF NOT EXISTS idx_shifts_completed_date ON shifts(completed, date);
  CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_entries(start_date, end_date);
`);

// -----------------------------------------
// Rota history — "what did the rota look like, and what changed when?"
// -----------------------------------------
// Every insert, update and delete on `shifts` (yours) and `colleague_shifts` (the
// team calendar) is written to rota_history by SQLite triggers. Triggers rather
// than calls from each route, so it doesn't matter which code path made the
// change — screenshot import, Rotageek sync, bulk delete, hand edit, restore —
// it is all recorded. rotaHistoryCore.js replays the events to show the rota as
// it stood on any past date.
//   op       insert | update | delete
//   date     the shift's date after the change (the old date, for a delete)
//   old_date the shift's date before an update — so a shift moved out of a week
//            is still found when you look at that week
//   old_json / new_json  the row before / after (just the columns that matter)
//   source   where the change came from, from rota_history_ctx.source — set by
//            db.withHistorySource() around syncs and imports; NULL = edited in the app
db.exec(`
  CREATE TABLE IF NOT EXISTS rota_history (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    at       TEXT NOT NULL DEFAULT (datetime('now')),
    tbl      TEXT NOT NULL,
    row_id   INTEGER NOT NULL,
    op       TEXT NOT NULL,
    date     TEXT,
    old_date TEXT,
    old_json TEXT,
    new_json TEXT,
    source   TEXT,
    note     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_rota_history_row      ON rota_history(tbl, row_id);
  CREATE INDEX IF NOT EXISTS idx_rota_history_date     ON rota_history(date);
  CREATE INDEX IF NOT EXISTS idx_rota_history_old_date ON rota_history(old_date);
  CREATE INDEX IF NOT EXISTS idx_rota_history_at       ON rota_history(at);

  CREATE TABLE IF NOT EXISTS rota_history_ctx (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    source     TEXT,
    enabled    INTEGER NOT NULL DEFAULT 1,
    started_at TEXT
  );
  INSERT OR IGNORE INTO rota_history_ctx (id, source, enabled) VALUES (1, NULL, 1);
`);
// A crash mid-import must not leave a stale label on the next boot's changes.
db.prepare('UPDATE rota_history_ctx SET source = NULL, enabled = 1 WHERE id = 1').run();

// First boot with this feature: remember when recording began, and seed your own
// shifts' past from the audit log, which has been recording creates / edits /
// deletes with old and new values for longer than this table has existed.
// (The team calendar had no log at all, so for that the best that can be known
// about the past is each row's created_at.)
{
  const firstBoot = db.prepare(
    "UPDATE rota_history_ctx SET started_at = datetime('now') WHERE id = 1 AND started_at IS NULL"
  ).run().changes > 0;
  if (firstBoot) {
    try {
      const OPS = {
        created: 'insert', sync_created: 'insert',
        deleted: 'delete',
        updated: 'update', sync_changed: 'update',
        sync_break_updated: 'update', break_corrected: 'update', break_audit_corrected: 'update',
      };
      const parse = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };
      const audit = db.prepare(`
        SELECT shift_id, action, old_values, new_values, source, note, created_at
        FROM shift_audit_log WHERE shift_id IS NOT NULL ORDER BY created_at, id
      `).all().filter(r => OPS[r.action]);

      // Break-only entries carry no date, so borrow it from any other entry for the
      // same shift, or from the shift itself if it still exists.
      const knownDate = {};
      for (const r of audit) {
        const d = (parse(r.new_values) || {}).date || (parse(r.old_values) || {}).date;
        if (d) knownDate[r.shift_id] = d;
      }
      const curDate = db.prepare('SELECT date FROM shifts WHERE id = ?');
      const ins = db.prepare(`
        INSERT INTO rota_history (at, tbl, row_id, op, date, old_date, old_json, new_json, source, note)
        VALUES (?, 'shifts', ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.transaction(() => {
        for (const r of audit) {
          const oldV = parse(r.old_values), newV = parse(r.new_values);
          const date = (newV && newV.date) || (oldV && oldV.date) || knownDate[r.shift_id]
            || (curDate.get(r.shift_id) || {}).date || null;
          const oldDate = (oldV && oldV.date) || null;
          ins.run(r.created_at, r.shift_id, OPS[r.action], date, oldDate,
            oldV ? JSON.stringify(oldV) : null, newV ? JSON.stringify(newV) : null,
            r.source || null, r.note || null);
        }
      })();
      console.log('[RotaHistory] Seeded ' + audit.length + ' event(s) from the audit log');
    } catch (e) { console.error('[RotaHistory] audit backfill failed:', e.message); }
  }
}

// Triggers are dropped and rebuilt on every boot so their definition always
// follows this code. Only the columns that make a shift a different shift (or
// change its hours) fire an UPDATE event — Google Calendar ids, updated_at and
// the like are not history.
{
  const SHIFT_COLS = ['date', 'start_time', 'end_time', 'break_scheduled_minutes', 'break_taken_minutes',
    'hours_worked', 'hours_paid', 'completed', 'absence_type', 'is_bank_holiday'];
  const COL_COLS   = ['colleague_id', 'date', 'start_time', 'end_time', 'shift_type', 'store'];

  const rowJson = (which, cols, extra) => 'json_object(' + cols.map(c => `'${c}', ${which}.${c}`)
    .concat(extra || [], [`'created_at', ${which}.created_at`]).join(', ') + ')';
  const nameOf = which => `'name', (SELECT name FROM colleagues WHERE id = ${which}.colleague_id)`;
  const colExtra = which => [nameOf(which), `'import_batch_id', ${which}.import_batch_id`];
  const src = '(SELECT source FROM rota_history_ctx WHERE id = 1)';
  const on  = '(SELECT enabled FROM rota_history_ctx WHERE id = 1) = 1';
  const changed = cols => '(' + cols.map(c => `OLD.${c} IS NOT NEW.${c}`).join(' OR ') + ')';

  const make = (tbl, cols, extra) => `
    DROP TRIGGER IF EXISTS trg_rh_${tbl}_ins;
    DROP TRIGGER IF EXISTS trg_rh_${tbl}_upd;
    DROP TRIGGER IF EXISTS trg_rh_${tbl}_del;
    CREATE TRIGGER trg_rh_${tbl}_ins AFTER INSERT ON ${tbl} WHEN ${on}
    BEGIN
      INSERT INTO rota_history (tbl, row_id, op, date, new_json, source)
      VALUES ('${tbl}', NEW.id, 'insert', NEW.date, ${rowJson('NEW', cols, extra && extra('NEW'))}, ${src});
    END;
    CREATE TRIGGER trg_rh_${tbl}_upd AFTER UPDATE ON ${tbl} WHEN ${on} AND ${changed(cols)}
    BEGIN
      INSERT INTO rota_history (tbl, row_id, op, date, old_date, old_json, new_json, source)
      VALUES ('${tbl}', NEW.id, 'update', NEW.date, OLD.date,
        ${rowJson('OLD', cols, extra && extra('OLD'))}, ${rowJson('NEW', cols, extra && extra('NEW'))}, ${src});
    END;
    CREATE TRIGGER trg_rh_${tbl}_del AFTER DELETE ON ${tbl} WHEN ${on}
    BEGIN
      INSERT INTO rota_history (tbl, row_id, op, date, old_json, source)
      VALUES ('${tbl}', OLD.id, 'delete', OLD.date, ${rowJson('OLD', cols, extra && extra('OLD'))}, ${src});
    END;
  `;
  db.exec(make('shifts', SHIFT_COLS));
  db.exec(make('colleague_shifts', COL_COLS, colExtra));
}
// INSERT OR REPLACE (a manually re-added team shift) only fires the delete
// trigger for the row it replaces when recursive triggers are on.
db.pragma('recursive_triggers = ON');

// Label the changes made while fn runs (a sync, an import) so the history can say
// where they came from. Synchronous only — it is a flag on the connection, so
// never hold it across an await.
function setHistorySource(label) {
  db.prepare('UPDATE rota_history_ctx SET source = ? WHERE id = 1').run(label || null);
}
db.setHistorySource = setHistorySource;
db.withHistorySource = (label, fn) => {
  setHistorySource(label);
  try { return fn(); } finally { setHistorySource(null); }
};

// -----------------------------------------
// Seed default data (only if tables are empty)
// -----------------------------------------

const rateCount = db.prepare('SELECT COUNT(*) as c FROM pay_rates').get();
if (rateCount.c === 0) {
  const insertRate = db.prepare(
    'INSERT INTO pay_rates (effective_date, hourly_rate, contracted_hours_per_week, notes) VALUES (?, ?, ?, ?)'
  );
  // Example starting rate so the app can cost shifts out of the box. Change it
  // (and add your own pay-rise history) under Pay Rates — dated rates mean past
  // weeks stay costed at whatever rate applied then.
  insertRate.run('2024-01-01', 12.21, 16, 'Example rate — edit under Pay Rates');
}

const settingCount = db.prepare('SELECT COUNT(*) as c FROM settings').get();
if (settingCount.c === 0) {
  const insertSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  insertSetting.run('default_distance_miles', '5');
  insertSetting.run('default_break_minutes', '30');
  insertSetting.run('employee_name', 'Your Name');
  insertSetting.run('employer', 'Screwfix');
}

// -----------------------------------------
// Helper: get the applicable pay rate for a given date
// -----------------------------------------

function getPayRateForDate(date) {
  return db.prepare(`
    SELECT * FROM pay_rates
    WHERE effective_date <= ?
    ORDER BY effective_date DESC
    LIMIT 1
  `).get(date);
}

// -----------------------------------------
// Helper: calculate hours worked
// -----------------------------------------

function calcHoursWorked(start_time, end_time, breakMins) {
  const [sh, sm] = start_time.split(':').map(Number);
  const [eh, em] = end_time.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  mins -= (parseInt(breakMins, 10) || 0);
  if (mins < 0) mins = 0;
  return Math.round((mins / 60) * 100) / 100;
}

// -----------------------------------------
// Helper: effective hourly rate for a colleague (V2.0 pay profiles)
// Hourly staff: the stored hourly_rate, as-is.
// Salaried staff: Annual Salary / (52 * Nominal Weekly Hours), rounded to 2dp.
// Returns null if the inputs needed for that pay type aren't set yet.
// -----------------------------------------
function rateFromPayFields(src) {
  if (!src) return null;
  if (src.pay_type === 'salaried') {
    if (!src.annual_salary || !src.nominal_weekly_hours) return null;
    return Math.round((src.annual_salary / (52 * src.nominal_weekly_hours)) * 100) / 100;
  }
  return src.hourly_rate != null ? src.hourly_rate : null;
}

// The colleague's own figures are consulted only when they're flagged as an
// exception; otherwise the rate comes from their role, as of `date`. Passing a
// date matters — costing a shift from March against today's rate would quietly
// backdate every pay rise. Falls back to the colleague's own fields when the
// role has no rate on file yet, so nothing goes to null mid-migration.
function effectiveHourlyRate(colleague, date) {
  if (!colleague) return null;
  if (colleague.pay_override) return rateFromPayFields(colleague);
  const onDate = date || new Date().toISOString().slice(0, 10);
  const roleRate = rateFromPayFields(rolePayForDate(colleague.job_tier, onDate));
  return roleRate != null ? roleRate : rateFromPayFields(colleague);
}

/** Cost of a single shift for this colleague: duration (hrs) * effective hourly rate. */
function shiftCost(colleague, durationHours, date) {
  const rate = effectiveHourlyRate(colleague, date);
  if (rate == null || durationHours == null) return null;
  return Math.round(durationHours * rate * 100) / 100;
}

/**
 * Auto-calculate break duration from shift length — the rota's break policy:
 *   ≤ 4h30 → 0 min · 4h30–6h → 15 min · 6h–8h → 30 min · over 8h → 45 min
 * Break increases only when the length EXCEEDS the boundary (strict >), so a
 * 6h00 shift is 15 min and an 8h00 shift is 30 min.
 *
 * Lives here rather than in server.js because colleague shift costing needs it
 * too, and the policy is the same for everyone — a copy that could drift is
 * the last thing pay maths needs.
 */
function autoBreakMinutes(startTime, endTime) {
  if (!startTime || !endTime) return 0;
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  // The 4h30 step is inclusive and the 6h step is not, which looks like a typo
  // and isn't — it is what Rotageek's own journal does, and it matches how the
  // two rules are worded. The lower one is the company's ("4.5 hours or more"):
  // 16 Feb, 14 Aug and 16 Sep 2026 are all exactly 4h30 and all carry "15m
  // unpaid", where this used to return 0 and count each of them 0.25h long. The
  // upper one is the Working Time Regulations entitlement, which is for working
  // *more than* 6 hours: 19 Aug 2026 is exactly 6h00 and carries 15m, not 30m,
  // while 6h15 carries 30m. Don't "tidy" these into matching each other.
  //
  // 8h is assumed to follow 6h's wording; no shift in the data lands on it.
  const T430 = 4 * 60 + 30;
  if (mins > 8 * 60)  return 45;
  if (mins > 6 * 60)  return 30;
  if (mins >= T430)   return 15;
  return 0;
}

module.exports = {
  db, getPayRateForDate, calcHoursWorked, effectiveHourlyRate, shiftCost,
  autoBreakMinutes, rolePayForDate, ROLES, ROLE_LABELS, ROLE_DEFAULT_PAY_TYPE,
  contractHoursForColleagueOnDate,
};
