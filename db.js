const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'data.sqlite'), {
  verbose: process.env.DEBUG ? console.log : undefined
});

// users
db.prepare(`
  CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    first_name TEXT,
    username TEXT,
    is_partner BOOLEAN DEFAULT 0
  )
`).run();

// categories
db.prepare(`
  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK (type IN ('income','expense')),
    name TEXT NOT NULL
  )
`).run();

// transactions
db.prepare(`
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('income','expense')),
    category_id INTEGER,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'UAH' CHECK (currency IN ('UAH','USD')),
    note TEXT,
    is_shared BOOLEAN DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY(user_id) REFERENCES users(user_id),
    FOREIGN KEY(category_id) REFERENCES categories(id)
  )
`).run();

// invitations
db.prepare(`
  CREATE TABLE IF NOT EXISTS invitations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_code TEXT UNIQUE NOT NULL,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    is_active BOOLEAN DEFAULT 1,
    FOREIGN KEY(created_by) REFERENCES users(user_id)
  )
`).run();

// currency_rates
db.prepare(`
  CREATE TABLE IF NOT EXISTS currency_rates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_currency TEXT NOT NULL,
    to_currency TEXT NOT NULL,
    rate REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`).run();

// Добавляем курс по умолчанию (примерный курс 1 USD = 40 UAH)
const rateExists = db.prepare(`SELECT COUNT(*) as count FROM currency_rates`).get();
if (rateExists.count === 0) {
  db.prepare(`
    INSERT INTO currency_rates (from_currency, to_currency, rate)
    VALUES ('USD', 'UAH', 40.0), ('UAH', 'USD', 0.025)
  `).run();
}

// user_settings для хранения языковых настроек
db.prepare(`
  CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER PRIMARY KEY,
    language TEXT DEFAULT 'ru' CHECK (language IN ('ru', 'en', 'uk')),
    FOREIGN KEY(user_id) REFERENCES users(user_id)
  )
`).run();

// groups - группы для совместного бюджета (семьи, пары и т.д.)
db.prepare(`
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY(created_by) REFERENCES users(user_id)
  )
`).run();

// group_members - участники групп
db.prepare(`
  CREATE TABLE IF NOT EXISTS group_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY(group_id) REFERENCES groups(id),
    FOREIGN KEY(user_id) REFERENCES users(user_id),
    UNIQUE(group_id, user_id)
  )
`).run();

// category_budgets - бюджеты на категории
db.prepare(`
  CREATE TABLE IF NOT EXISTS category_budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    category_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'UAH' CHECK (currency IN ('UAH','USD')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY(group_id) REFERENCES groups(id),
    FOREIGN KEY(category_id) REFERENCES categories(id),
    UNIQUE(group_id, category_id, currency)
  )
`).run();

// seed default categories if empty
const count = db.prepare(`SELECT COUNT(*) AS c FROM categories`).get().c;
if (count === 0) {
  const seed = db.prepare(`INSERT INTO categories (type, name) VALUES (?, ?)`);
  [
    ['expense','Развлечения'],
    ['expense','Аренда квартиры'],
    ['expense','Транспорт'],
    ['expense','Продукты'],
    ['expense','Здоровье'],
    ['expense','Прочее'],
    ['expense','Коммунальные'],
    ['expense','Оплата подписки'],
    ['expense','Конвертация валют'],
    ['income','Зарплата'],
    ['income','Подработка'],
    ['income','Переводы'],
    ['income','Конвертация валют']
  ].forEach(([type, name]) => seed.run(type, name));
}

module.exports = db;
