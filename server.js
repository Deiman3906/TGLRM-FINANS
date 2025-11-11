require('dotenv').config();
const express = require('express');
const { Telegraf, session } = require('telegraf');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Инициализация бота
const botToken = process.env.BOT_TOKEN;
if (!botToken) {
  console.log('Укажи BOT_TOKEN в .env');
  process.exit(1);
}

const bot = new Telegraf(botToken);

// Временное хранилище для данных пользователей (вместо session)
const userStates = new Map();

// Получить состояние пользователя
const getUserState = (userId) => {
  if (!userStates.has(userId)) {
    userStates.set(userId, {});
  }
  return userStates.get(userId);
};

// Установить состояние пользователя
const setUserState = (userId, state) => {
  userStates.set(userId, state);
};

// Очистить состояние пользователя
const clearUserState = (userId) => {
  userStates.delete(userId);
};

// Добавляем middleware для сессий (оставляем для совместимости)
bot.use(session());

// helpers
const getOrCreateUser = (ctx) => {
  try {
  const user = ctx.from;
  db.prepare(`
    INSERT OR IGNORE INTO users (user_id, first_name, username)
    VALUES (?, ?, ?)
  `).run(user.id, user.first_name || '', user.username || '');
  return user;
  } catch (error) {
    console.error('Error in getOrCreateUser:', error);
    return null;
  }
};

const getUserLanguage = (userId) => {
  try {
    const result = db.prepare('SELECT language FROM user_settings WHERE user_id = ?').get(userId);
    return result ? result.language : 'ru';
  } catch (error) {
    console.error('Error getting user language:', error);
    return 'ru';
  }
};

const setUserLanguage = (userId, language) => {
  try {
    db.prepare(`
      INSERT OR REPLACE INTO user_settings (user_id, language)
      VALUES (?, ?)
    `).run(userId, language);
  } catch (error) {
    console.error('Error setting user language:', error);
  }
};

// Создание и отправка бэкапа БД
const createAndSendBackup = async (ctx, userId) => {
  try {
    const fs = require('fs');
    const path = require('path');
    
    const dbPath = path.join(__dirname, 'data.sqlite');
    const backupName = `backup_${Date.now()}.sqlite`;
    const backupPath = path.join(__dirname, backupName);
    
    // Копируем файл БД
    fs.copyFileSync(dbPath, backupPath);
    
    const stats = fs.statSync(backupPath);
    const date = new Date().toLocaleString('ru-RU');
    
    await ctx.replyWithDocument(
      { source: backupPath, filename: backupName },
      {
        caption: `📦 <b>Резервная копия базы данных</b>\n\n📅 Дата: ${date}\n💾 Размер: ${(stats.size / 1024).toFixed(2)} КБ\n\n💡 Сохраните этот файл! Можно будет восстановить данные из него.`,
        parse_mode: 'HTML'
      }
    );
    
    // Удаляем временный файл
    fs.unlinkSync(backupPath);
    
    console.log(`Backup created and sent to user ${userId}`);
    return true;
  } catch (error) {
    console.error('Error creating backup:', error);
    return false;
  }
};

// Получить или создать группу для пользователя
const getOrCreateUserGroup = (userId) => {
  try {
    // Проверяем, состоит ли пользователь в какой-либо группе
    const membership = db.prepare(`
      SELECT group_id FROM group_members WHERE user_id = ?
    `).get(userId);
    
    if (membership) {
      return membership.group_id;
    }
    
    // Если нет, создаем новую группу
    const result = db.prepare(`
      INSERT INTO groups (name, created_by) VALUES (?, ?)
    `).run(`Группа пользователя ${userId}`, userId);
    
    const groupId = result.lastInsertRowid;
    
    // Добавляем пользователя в группу
    db.prepare(`
      INSERT INTO group_members (group_id, user_id) VALUES (?, ?)
    `).run(groupId, userId);
    
    return groupId;
  } catch (error) {
    console.error('Error in getOrCreateUserGroup:', error);
    return null;
  }
};

// Получить ID группы пользователя
const getUserGroupId = (userId) => {
  try {
    const membership = db.prepare(`
      SELECT group_id FROM group_members WHERE user_id = ?
    `).get(userId);
    return membership ? membership.group_id : null;
  } catch (error) {
    console.error('Error getting user group:', error);
    return null;
  }
};

// Добавить пользователя в группу
const addUserToGroup = (userId, groupId) => {
  try {
    db.prepare(`
      INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)
    `).run(groupId, userId);
    return true;
  } catch (error) {
    console.error('Error adding user to group:', error);
    return false;
  }
};

// Получить всех членов группы
const getGroupMembers = (groupId) => {
  try {
    return db.prepare(`
      SELECT u.user_id, u.first_name, u.username 
      FROM group_members gm
      JOIN users u ON gm.user_id = u.user_id
      WHERE gm.group_id = ?
    `).all(groupId);
  } catch (error) {
    console.error('Error getting group members:', error);
    return [];
  }
};

// Получаем категории для inline кнопок
const getCategoryInlineButtons = (type) => {
  const categories = db.prepare(`
    SELECT id, name FROM categories 
    WHERE type = ? 
    ORDER BY name
  `).all(type);
  
  const buttons = categories.map(cat => 
    [{ text: cat.name, callback_data: `category_${cat.id}` }]
  );
  
  return { inline_keyboard: buttons };
};

// Главное меню
const mainMenu = () => ({
  keyboard: [
    [{ text: '🚀 Старт' }]
  ],
  resize_keyboard: true
});

// Обработчики команд
bot.start(async (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const inviteCode = ctx.startPayload;
  
  if (inviteCode && inviteCode.startsWith('invite_')) {
    const code = inviteCode.replace('invite_', '');
    const invite = db.prepare('SELECT * FROM invitations WHERE invite_code = ? AND is_active = 1').get(code);
    
    if (invite) {
      // Получаем или создаем группу для создателя приглашения
      const creatorGroupId = getOrCreateUserGroup(invite.created_by);
      
      // Добавляем нового пользователя в группу
      if (creatorGroupId) {
        addUserToGroup(user.id, creatorGroupId);
        
        // Получаем информацию о группе
        const members = getGroupMembers(creatorGroupId);
        const memberNames = members.map(m => m.first_name || m.username || 'Пользователь').join(', ');
        
        ctx.reply(`🎉 <b>Добро пожаловать в совместный бюджет!</b>\n\n👥 <b>Участники группы:</b> ${memberNames}\n\n✅ Теперь вы видите все транзакции группы и можете добавлять свои!\n\n💡 <b>Что это значит:</b>\n• Вы видите все доходы и расходы группы\n• Можете добавлять свои транзакции\n• Общий отчет для всех участников\n• Совместные бюджеты на категории`, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '💰 Доход', callback_data: 'add_income' },
                { text: '💸 Расход', callback_data: 'add_expense' }
              ],
              [
                { text: '📊 Отчет', callback_data: 'view_report' },
                { text: '📁 Категории', callback_data: 'view_categories' }
              ],
              [
                { text: '💼 Бюджеты', callback_data: 'manage_budgets' }
              ],
              [
                { text: '👥 Пригласить пользователя', callback_data: 'invite_user' },
                { text: '⚙️ Управление', callback_data: 'manage_invites' }
              ]
            ]
          }
        });
      }
      return;
    }
  }
  
  // Создаем группу для нового пользователя при первом входе
  getOrCreateUserGroup(user.id);
  
  // Обычное приветствие
  ctx.reply(`🎯 <b>Добро пожаловать в финансовый бот!</b>\n\n💰 Управляйте своими финансами легко и удобно!\n\n<b>Возможности:</b>\n• 💸 Учет доходов и расходов\n• 💱 Поддержка UAH и USD\n• 📊 Детальная отчетность\n• 👥 Совместное ведение бюджета\n• 💼 Бюджеты на категории\n• 🌐 Многоязычность\n\nНажмите <b>🚀 Старт</b> для начала работы!`, {
    parse_mode: 'HTML',
    reply_markup: mainMenu()
  });
});

// Обработчик кнопки Старт
bot.hears('🚀 Старт', (ctx) => {
  ctx.reply('🎯 <b>Выберите действие:</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '💰 Доход', callback_data: 'add_income' },
          { text: '💸 Расход', callback_data: 'add_expense' }
        ],
        [
          { text: '📊 Отчет', callback_data: 'view_report' },
          { text: '💼 Бюджеты', callback_data: 'manage_budgets' }
        ],
        [
          { text: '📝 История транзакций', callback_data: 'view_history' }
        ],
        [
          { text: '💱 Конвертация валют', callback_data: 'currency_conversion' }
        ],
        [
          { text: '👥 Пригласить пользователя', callback_data: 'invite_user' },
          { text: '⚙️ Управление', callback_data: 'manage_invites' }
        ],
        [
          { text: '🗑️ Очистить историю', callback_data: 'clear_history' }
        ]
      ]
    },
    parse_mode: 'HTML'
  });
});

// Обработчики inline кнопок
bot.action('add_income', (ctx) => {
  ctx.reply('💵 <b>Выберите валюту для дохода:</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🇺🇦 Гривна (₴)', callback_data: 'currency_UAH_income' },
          { text: '🇺🇸 Доллар ($)', callback_data: 'currency_USD_income' }
        ],
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    },
    parse_mode: 'HTML'
  });
});

bot.action('add_expense', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'choose_category', type: 'expense', currency: 'UAH', isShared: false });
  ctx.reply('🇺🇦 <b>Выбери категорию расхода ₴:</b>', { 
    reply_markup: getCategoryInlineButtons('expense'),
    parse_mode: 'HTML' 
  });
});

bot.action('view_report', async (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  // Создаем группу автоматически, если её нет
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: не удалось создать группу');

  // Получаем всех членов группы
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);

  // Получаем транзакции ВСЕЙ группы
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t 
    LEFT JOIN categories c ON t.category_id = c.id 
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
  `).all(...memberIds);

  let totalIncomeUAH = 0;
  let totalExpenseUAH = 0;
  let totalIncomeUSD = 0;
  let totalExpenseUSD = 0;

  // Расходы по категориям
  const expensesByCategory = {};

  transactions.forEach(t => {
    if (t.type === 'income') {
      if (t.currency === 'UAH') totalIncomeUAH += t.amount;
      else totalIncomeUSD += t.amount;
    } else {
      if (t.currency === 'UAH') totalExpenseUAH += t.amount;
      else totalExpenseUSD += t.amount;
      
      // Группируем расходы по категориям
      const key = `${t.category_name}_${t.currency}`;
      if (!expensesByCategory[key]) {
        expensesByCategory[key] = {
          name: t.category_name,
          currency: t.currency,
          amount: 0,
          categoryId: t.category_id
        };
      }
      expensesByCategory[key].amount += t.amount;
    }
  });

  const balanceUAH = totalIncomeUAH - totalExpenseUAH;
  const balanceUSD = totalIncomeUSD - totalExpenseUSD;

  let report = '📊 <b>Финансовый отчет группы</b>\n\n';
  
  if (members.length > 1) {
    report += `👥 <b>Участники:</b> ${members.map(m => m.first_name || m.username).join(', ')}\n\n`;
  }
  
  report += `💰 <b>Доходы:</b>\n`;
  report += `🇺🇦 Гривны: <b>${totalIncomeUAH.toFixed(2)}₴</b>\n`;
  report += `🇺🇸 Доллары: <b>${totalIncomeUSD.toFixed(2)}$</b>\n\n`;
  
  report += `💸 <b>Расходы:</b>\n`;
  report += `🇺🇦 Гривны: <b>${totalExpenseUAH.toFixed(2)}₴</b>\n`;
  report += `🇺🇸 Доллары: <b>${totalExpenseUSD.toFixed(2)}$</b>\n\n`;

  // Получаем бюджеты для группы
  const budgets = db.prepare(`
    SELECT cb.*, c.name as category_name
    FROM category_budgets cb
    JOIN categories c ON cb.category_id = c.id
    WHERE cb.group_id = ?
    ORDER BY c.name
  `).all(groupId);
  
  // Показываем бюджеты и расходы по категориям
  if (budgets.length > 0) {
    report += `💼 <b>Бюджеты по категориям:</b>\n\n`;
    
    budgets.forEach(budget => {
      const key = `${budget.category_name}_${budget.currency}`;
      const spent = expensesByCategory[key] ? expensesByCategory[key].amount : 0;
      const currencySymbol = budget.currency === 'UAH' ? '₴' : '$';
      const currencyFlag = budget.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
      
      const percent = budget.amount > 0 ? (spent / budget.amount * 100).toFixed(1) : 0;
      const emoji = percent > 100 ? '🔴' : percent > 80 ? '🟡' : spent > 0 ? '🟢' : '⚪';
      
      report += `${emoji} ${currencyFlag} <b>${budget.category_name}</b>\n`;
      report += `   Потрачено: <b>${spent.toFixed(2)}${currencySymbol}</b> / Лимит: <b>${budget.amount.toFixed(2)}${currencySymbol}</b>\n`;
      report += `   Прогресс: ${percent}%\n\n`;
    });
  }
  
  // Показываем расходы по категориям БЕЗ бюджета
  const categoriesWithBudget = budgets.map(b => `${b.category_name}_${b.currency}`);
  const categoriesWithoutBudget = Object.values(expensesByCategory).filter(cat => {
    const key = `${cat.name}_${cat.currency}`;
    return !categoriesWithBudget.includes(key);
  });
  
  if (categoriesWithoutBudget.length > 0) {
    report += `📋 <b>Расходы без бюджета:</b>\n`;
    categoriesWithoutBudget.forEach(cat => {
      const currencySymbol = cat.currency === 'UAH' ? '₴' : '$';
      report += `• ${cat.name}: <b>${cat.amount.toFixed(2)}${currencySymbol}</b>\n`;
    });
    report += '\n';
  }
  
  report += `💳 <b>Общий баланс:</b>\n`;
  report += `🇺🇦 Гривны: <b>${balanceUAH.toFixed(2)}₴</b>\n`;
  report += `🇺🇸 Доллары: <b>${balanceUSD.toFixed(2)}$</b>`;

  ctx.reply(report, { 
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '💼 Установить бюджеты', callback_data: 'manage_budgets' }],
        [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

bot.action('view_categories', (ctx) => {
  const incomeCategories = db.prepare(`
    SELECT name FROM categories WHERE type = 'income' ORDER BY name
  `).all();
  
  const expenseCategories = db.prepare(`
    SELECT name FROM categories WHERE type = 'expense' ORDER BY name
  `).all();

  let categories = '📁 <b>Категории</b>\n\n';
  
  categories += '💰 <b>Доходы:</b>\n';
  incomeCategories.forEach(cat => {
    categories += `• ${cat.name}\n`;
  });
  
  categories += '\n💸 <b>Расходы:</b>\n';
  expenseCategories.forEach(cat => {
    categories += `• ${cat.name}\n`;
  });

  ctx.reply(categories, { 
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// История транзакций
bot.action('view_history', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  ctx.reply('📝 <b>История транзакций</b>\n\nВыберите тип:', {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '💰 Все доходы', callback_data: 'history_income' },
          { text: '💸 Все расходы', callback_data: 'history_expense' }
        ],
        [
          { text: '📋 Все транзакции', callback_data: 'history_all' }
        ],
        [
          { text: '📁 По категориям', callback_data: 'history_by_category' }
        ],
        [
          { text: '🔙 Назад', callback_data: 'cancel_operation' }
        ]
      ]
    }
  });
});

// Показать все доходы
bot.action('history_income', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.type = 'income'
    AND t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
    LIMIT 20
  `).all(...memberIds);
  
  if (transactions.length === 0) {
    return ctx.reply('💰 <b>История доходов</b>\n\n❌ Доходов еще нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '➕ Добавить доход', callback_data: 'add_income' }],
          [{ text: '🔙 Назад', callback_data: 'view_history' }]
        ]
      }
    });
  }
  
  let message = '💰 <b>История доходов</b>\n\n';
  message += `📋 Показано последних ${transactions.length} записей:\n\n`;
  
  transactions.forEach(t => {
    const date = new Date(t.created_at).toLocaleDateString('ru-RU');
    const currencySymbol = t.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = t.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    message += `${currencyFlag} <b>${t.amount.toFixed(2)}${currencySymbol}</b>\n`;
    message += `📁 ${t.category_name || 'Без категории'}\n`;
    if (t.note) message += `📝 ${t.note}\n`;
    message += `👤 ${t.user_name || 'Пользователь'}\n`;
    message += `📅 ${date}\n\n`;
  });
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'view_history' }]
      ]
    }
  });
});

// Показать все расходы
bot.action('history_expense', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.type = 'expense'
    AND t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
  `).all(...memberIds);
  
  if (transactions.length === 0) {
    return ctx.reply('💸 <b>История расходов</b>\n\n❌ Расходов еще нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '➕ Добавить расход', callback_data: 'add_expense' }],
          [{ text: '🔙 Назад', callback_data: 'view_history' }]
        ]
      }
    });
  }
  
  // Группируем транзакции ТОЛЬКО по комментарию и валюте (игнорируем регистр и категорию)
  const groupedTransactions = {};
  
  transactions.forEach(t => {
    const noteKey = (t.note || 'Без комментария').toLowerCase().trim();
    const key = `${noteKey}_${t.currency}`;
    if (!groupedTransactions[key]) {
      groupedTransactions[key] = {
        note: t.note || 'Без комментария',
        currency: t.currency,
        categories: new Set(),
        totalAmount: 0,
        count: 0,
        users: new Set()
      };
    }
    groupedTransactions[key].totalAmount += t.amount;
    groupedTransactions[key].count += 1;
    groupedTransactions[key].categories.add(t.category_name);
    if (t.user_name) groupedTransactions[key].users.add(t.user_name);
  });
  
  let message = '💸 <b>История расходов</b>\n\n';
  message += `📊 Сгруппировано по комментариям:\n\n`;
  
  let totalUAH = 0;
  let totalUSD = 0;
  
  // Сортируем по сумме (от большей к меньшей)
  const sortedGroups = Object.values(groupedTransactions).sort((a, b) => b.totalAmount - a.totalAmount);
  
  sortedGroups.forEach(group => {
    const currencySymbol = group.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = group.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    message += `${currencyFlag} <b>${group.totalAmount.toFixed(2)}${currencySymbol}</b>\n`;
    message += `📝 ${group.note}\n`;
    if (group.categories.size > 0) {
      message += `📁 ${Array.from(group.categories).join(', ')}\n`;
    }
    message += `🔢 Транзакций: ${group.count}\n`;
    if (group.users.size > 0) {
      message += `👥 ${Array.from(group.users).join(', ')}\n`;
    }
    message += `\n`;
    
    if (group.currency === 'UAH') totalUAH += group.totalAmount;
    else totalUSD += group.totalAmount;
  });
  
  message += `💵 <b>Итого:</b>\n`;
  if (totalUAH > 0) message += `🇺🇦 ${totalUAH.toFixed(2)}₴\n`;
  if (totalUSD > 0) message += `🇺🇸 ${totalUSD.toFixed(2)}$\n`;
  message += `\n📋 Всего записей: ${transactions.length}`;
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📋 Детальная история', callback_data: 'history_expense_detail' }],
        [{ text: '🔙 Назад', callback_data: 'view_history' }]
      ]
    }
  });
});

// Детальная история расходов
bot.action('history_expense_detail', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.type = 'expense'
    AND t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
    LIMIT 20
  `).all(...memberIds);
  
  let message = '💸 <b>История расходов</b>\n\n';
  message += `📋 Детальная история (последние 20):\n\n`;
  
  transactions.forEach(t => {
    const date = new Date(t.created_at).toLocaleDateString('ru-RU');
    const currencySymbol = t.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = t.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    message += `${currencyFlag} <b>${t.amount.toFixed(2)}${currencySymbol}</b>\n`;
    message += `📁 ${t.category_name || 'Без категории'}\n`;
    if (t.note) message += `📝 ${t.note}\n`;
    message += `👤 ${t.user_name || 'Пользователь'}\n`;
    message += `📅 ${date}\n\n`;
  });
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Сгруппировать', callback_data: 'history_expense' }],
        [{ text: '🔙 Назад', callback_data: 'view_history' }]
      ]
    }
  });
});

// Показать все транзакции
bot.action('history_all', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
    LIMIT 20
  `).all(...memberIds);
  
  if (transactions.length === 0) {
    return ctx.reply('📋 <b>История транзакций</b>\n\n❌ Транзакций еще нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'view_history' }]
        ]
      }
    });
  }
  
  let message = '📋 <b>Все транзакции</b>\n\n';
  message += `📝 Показано последних ${transactions.length} записей:\n\n`;
  
  transactions.forEach(t => {
    const date = new Date(t.created_at).toLocaleDateString('ru-RU');
    const currencySymbol = t.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = t.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    const typeIcon = t.type === 'income' ? '💰' : '💸';
    const typeText = t.type === 'income' ? 'Доход' : 'Расход';
    
    message += `${typeIcon} <b>${typeText}</b>\n`;
    message += `${currencyFlag} <b>${t.amount.toFixed(2)}${currencySymbol}</b>\n`;
    message += `📁 ${t.category_name || 'Без категории'}\n`;
    if (t.note) message += `📝 ${t.note}\n`;
    message += `👤 ${t.user_name || 'Пользователь'}\n`;
    message += `📅 ${date}\n\n`;
  });
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'view_history' }]
      ]
    }
  });
});

// История по категориям
bot.action('history_by_category', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Получаем категории, по которым есть транзакции
  const categoriesWithTransactions = db.prepare(`
    SELECT DISTINCT c.id, c.name, c.type
    FROM transactions t
    JOIN categories c ON t.category_id = c.id
    WHERE t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY c.type, c.name
  `).all(...memberIds);
  
  if (categoriesWithTransactions.length === 0) {
    return ctx.reply('📁 <b>История по категориям</b>\n\n❌ Транзакций еще нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'view_history' }]
        ]
      }
    });
  }
  
  let message = '📁 <b>Выберите категорию:</b>\n\n';
  const buttons = [];
  
  categoriesWithTransactions.forEach(cat => {
    const icon = cat.type === 'income' ? '💰' : '💸';
    message += `${icon} ${cat.name}\n`;
    buttons.push([{ 
      text: `${icon} ${cat.name}`, 
      callback_data: `history_cat_${cat.id}` 
    }]);
  });
  
  buttons.push([{ text: '🔙 Назад', callback_data: 'view_history' }]);
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: buttons
    }
  });
});

// Показать транзакции конкретной категории
bot.action(/^history_cat_(\d+)$/, (ctx) => {
  const categoryId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) return ctx.reply('❌ Категория не найдена');
  
  const transactions = db.prepare(`
    SELECT t.*, u.first_name as user_name
    FROM transactions t
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.category_id = ?
    AND t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
  `).all(categoryId, ...memberIds);
  
  if (transactions.length === 0) {
    return ctx.reply(`📁 <b>${category.name}</b>\n\n❌ Транзакций нет`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'history_by_category' }]
        ]
      }
    });
  }
  
  // Группируем транзакции по комментарию и валюте (игнорируем регистр)
  const groupedTransactions = {};
  
  transactions.forEach(t => {
    const noteKey = (t.note || 'Без комментария').toLowerCase().trim();
    const key = `${noteKey}_${t.currency}`;
    if (!groupedTransactions[key]) {
      groupedTransactions[key] = {
        note: t.note || 'Без комментария',
        currency: t.currency,
        totalAmount: 0,
        count: 0,
        users: new Set()
      };
    }
    groupedTransactions[key].totalAmount += t.amount;
    groupedTransactions[key].count += 1;
    if (t.user_name) groupedTransactions[key].users.add(t.user_name);
  });
  
  const typeIcon = category.type === 'income' ? '💰' : '💸';
  let message = `${typeIcon} <b>${category.name}</b>\n\n`;
  message += `📊 Сгруппировано по комментариям:\n\n`;
  
  let totalUAH = 0;
  let totalUSD = 0;
  
  // Сортируем по сумме (от большей к меньшей)
  const sortedGroups = Object.values(groupedTransactions).sort((a, b) => b.totalAmount - a.totalAmount);
  
  sortedGroups.forEach(group => {
    const currencySymbol = group.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = group.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    message += `${currencyFlag} <b>${group.totalAmount.toFixed(2)}${currencySymbol}</b>\n`;
    message += `📝 ${group.note}\n`;
    message += `🔢 Транзакций: ${group.count}\n`;
    if (group.users.size > 0) {
      message += `👥 ${Array.from(group.users).join(', ')}\n`;
    }
    message += `\n`;
    
    if (group.currency === 'UAH') totalUAH += group.totalAmount;
    else totalUSD += group.totalAmount;
  });
  
  message += `💵 <b>Итого:</b>\n`;
  if (totalUAH > 0) message += `🇺🇦 ${totalUAH.toFixed(2)}₴\n`;
  if (totalUSD > 0) message += `🇺🇸 ${totalUSD.toFixed(2)}$\n`;
  message += `\n📋 Всего записей: ${transactions.length}`;
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📋 Детальная история', callback_data: `history_cat_detail_${categoryId}` }],
        [{ text: '🔙 К категориям', callback_data: 'history_by_category' }],
        [{ text: '🏠 Главное меню', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Детальная история по категории (без группировки)
bot.action(/^history_cat_detail_(\d+)$/, (ctx) => {
  const categoryId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) return ctx.reply('❌ Категория не найдена');
  
  const transactions = db.prepare(`
    SELECT t.*, u.first_name as user_name
    FROM transactions t
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.category_id = ?
    AND t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
    LIMIT 20
  `).all(categoryId, ...memberIds);
  
  const typeIcon = category.type === 'income' ? '💰' : '💸';
  let message = `${typeIcon} <b>${category.name}</b>\n\n`;
  message += `📋 Детальная история (последние 20):\n\n`;
  
  let totalUAH = 0;
  let totalUSD = 0;
  
  transactions.forEach(t => {
    const date = new Date(t.created_at).toLocaleDateString('ru-RU');
    const currencySymbol = t.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = t.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    message += `${currencyFlag} <b>${t.amount.toFixed(2)}${currencySymbol}</b>\n`;
    if (t.note) message += `📝 ${t.note}\n`;
    message += `👤 ${t.user_name || 'Пользователь'}\n`;
    message += `📅 ${date}\n\n`;
    
    if (t.currency === 'UAH') totalUAH += t.amount;
    else totalUSD += t.amount;
  });
  
  message += `💵 <b>Итого за показанные:</b>\n`;
  if (totalUAH > 0) message += `🇺🇦 ${totalUAH.toFixed(2)}₴\n`;
  if (totalUSD > 0) message += `🇺🇸 ${totalUSD.toFixed(2)}$`;
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Сгруппировать', callback_data: `history_cat_${categoryId}` }],
        [{ text: '🔙 К категориям', callback_data: 'history_by_category' }]
      ]
    }
  });
});

bot.action('currency_conversion', (ctx) => {
  ctx.reply('💱 <b>Конвертация валют</b>\n\nВыберите направление конвертации:', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🇺🇦 → 🇺🇸 Гривны в Доллары', callback_data: 'convert_UAH_to_USD' },
          { text: '🇺🇸 → 🇺🇦 Доллары в Гривны', callback_data: 'convert_USD_to_UAH' }
        ],
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    },
    parse_mode: 'HTML'
  });
});

bot.action('invite_user', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  const inviteCode = Math.random().toString(36).substring(2, 15);
  const botUsername = ctx.botInfo?.username || ctx.me?.username || '';
  const inviteLink = `https://t.me/${botUsername}?start=invite_${inviteCode}`;
  
  db.prepare(`
    INSERT INTO invitations (invite_code, created_by, created_at, is_active)
    VALUES (?, ?, datetime('now'), 1)
  `).run(inviteCode, user.id);

  ctx.reply(`🎉 <b>Приглашение создано!</b>\n\n🔗 <b>Ссылка для приглашения:</b>\n<code>${inviteLink}</code>\n\n📋 <b>Код приглашения:</b> <code>${inviteCode}</code>\n\nПоделитесь этой ссылкой с друзьями, чтобы они могли присоединиться к вашему финансовому боту!`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

bot.action('manage_invites', (ctx) => {
  ctx.reply('⚙️ <b>Управление</b>\n\nВыберите действие:', {
    reply_markup: {
      inline_keyboard: [
        [{ text: '👥 Мои приглашения', callback_data: 'view_my_invites' }],
        [{ text: '📦 Создать бэкап БД', callback_data: 'create_backup' }],
        [{ text: '🌐 Сменить язык', callback_data: 'change_language' }],
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    },
    parse_mode: 'HTML'
  });
});

// Создание бэкапа вручную
bot.action('create_backup', async (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  await ctx.reply('📦 Создаю резервную копию базы данных...', { parse_mode: 'HTML' });
  
  const success = await createAndSendBackup(ctx, user.id);
  
  if (success) {
    await ctx.reply('✅ Готово! Бэкап отправлен.\n\n💡 Сохраните файл в надежном месте. При необходимости сможете восстановить все данные.', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'manage_invites' }]
        ]
      }
    });
  } else {
    await ctx.reply('❌ Ошибка при создании бэкапа. Попробуйте позже.', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'manage_invites' }]
        ]
      }
    });
  }
});

bot.action('view_my_invites', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  const invites = db.prepare(`
    SELECT invite_code, created_at, is_active 
    FROM invitations 
    WHERE created_by = ? 
    ORDER BY created_at DESC
  `).all(user.id);

  let invitesText = '👥 <b>Мои приглашения</b>\n\n';
  
  if (invites.length === 0) {
    invitesText += 'У вас пока нет активных приглашений.';
  } else {
    const botUsername = ctx.botInfo?.username || ctx.me?.username || '';
    invites.forEach(invite => {
      const status = invite.is_active ? '✅ Активно' : '❌ Неактивно';
      const link = `https://t.me/${botUsername}?start=invite_${invite.invite_code}`;
      invitesText += `🔗 <b>${invite.invite_code}</b>\n`;
      invitesText += `📅 ${invite.created_at}\n`;
      invitesText += `${status}\n`;
      invitesText += `<code>${link}</code>\n\n`;
    });
  }

  ctx.reply(invitesText, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'manage_invites' }]
      ]
    }
  });
});

bot.action('change_language', (ctx) => {
  ctx.reply('🌐 <b>Выберите язык</b>\n\nChoose language\n\nОберіть мову:', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🇷🇺 Русский', callback_data: 'lang_ru' },
          { text: '🇺🇸 English', callback_data: 'lang_en' }
        ],
        [
          { text: '🇺🇦 Українська', callback_data: 'lang_uk' }
        ],
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    },
    parse_mode: 'HTML'
  });
});

bot.action(/^lang_(ru|en|uk)$/, (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  const language = ctx.match[1];
  setUserLanguage(user.id, language);
  
  const messages = {
    ru: '🇷🇺 Язык изменен на русский!',
    en: '🇺🇸 Language changed to English!',
    uk: '🇺🇦 Мову змінено на українську!'
  };

  ctx.reply(messages[language], {
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

bot.action('clear_history', (ctx) => {
  ctx.reply('🗑️ <b>Очистка истории</b>\n\nВыберите что удалить:', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📁 Очистить по категориям', callback_data: 'clear_by_category' }
        ],
        [
          { text: '🗑️ Удалить конкретную транзакцию', callback_data: 'delete_transaction' }
        ],
        [
          { text: '❌ Очистить ВСЁ полностью', callback_data: 'confirm_clear_all' }
        ],
        [
          { text: '🔙 Отмена', callback_data: 'cancel_operation' }
        ]
      ]
    },
    parse_mode: 'HTML'
  });
});

// Подтверждение полной очистки
bot.action('confirm_clear_all', async (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  // Создаем бэкап ПЕРЕД очисткой
  await ctx.reply('📦 Создаю резервную копию перед очисткой...', { parse_mode: 'HTML' });
  
  const backupSent = await createAndSendBackup(ctx, user.id);
  
  if (backupSent) {
    await ctx.reply('✅ Резервная копия отправлена!\n\n⚠️ <b>ВНИМАНИЕ!</b>\n\nТеперь подтвердите очистку:\n\n🔴 Будет удалено:\n• Все транзакции ВСЕХ участников\n• Все бюджеты\n• Вся группа\n\n⚠️ Это действие нельзя отменить!', {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Да, удалить ВСЁ', callback_data: 'confirm_clear' },
            { text: '❌ Отмена', callback_data: 'cancel_operation' }
          ]
        ]
      },
      parse_mode: 'HTML'
    });
  } else {
    await ctx.reply('❌ Ошибка при создании бэкапа. Очистка отменена для безопасности.', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
        ]
      }
    });
  }
});

// Очистка по категориям
bot.action('clear_by_category', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Получаем категории, по которым есть транзакции
  const categoriesWithTransactions = db.prepare(`
    SELECT DISTINCT c.id, c.name, c.type
    FROM transactions t
    JOIN categories c ON t.category_id = c.id
    WHERE t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY c.type, c.name
  `).all(...memberIds);
  
  if (categoriesWithTransactions.length === 0) {
    return ctx.reply('📁 <b>Очистка по категориям</b>\n\n❌ Транзакций нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'clear_history' }]
        ]
      }
    });
  }
  
  let message = '📁 <b>Выберите категорию для очистки:</b>\n\n';
  message += '⚠️ Будут удалены все транзакции этой категории для ВСЕХ участников группы!\n\n';
  
  const buttons = [];
  
  categoriesWithTransactions.forEach(cat => {
    const icon = cat.type === 'income' ? '💰' : '💸';
    buttons.push([{ 
      text: `🗑️ ${icon} ${cat.name}`, 
      callback_data: `clear_cat_all_${cat.id}` 
    }]);
  });
  
  buttons.push([{ text: '🔙 Назад', callback_data: 'clear_history' }]);
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: buttons
    }
  });
});

// Подтверждение очистки категории
bot.action(/^clear_cat_all_(\d+)$/, (ctx) => {
  const categoryId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) return ctx.reply('❌ Категория не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Считаем сколько транзакций будет удалено
  const count = db.prepare(`
    SELECT COUNT(*) as count
    FROM transactions
    WHERE category_id = ?
    AND user_id IN (${memberIds.map(() => '?').join(',')})
  `).get(categoryId, ...memberIds);
  
  const typeIcon = category.type === 'income' ? '💰' : '💸';
  
  ctx.reply(`⚠️ <b>Подтверждение удаления</b>\n\n${typeIcon} <b>${category.name}</b>\n\n🗑️ Будет удалено: <b>${count.count} транзакций</b>\n👥 У всех участников группы\n\nПродолжить?`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Да, удалить', callback_data: `confirm_clear_cat_${categoryId}` },
          { text: '❌ Отмена', callback_data: 'clear_by_category' }
        ]
      ]
    }
  });
});

// Выполнение очистки категории
bot.action(/^confirm_clear_cat_(\d+)$/, (ctx) => {
  const categoryId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) return ctx.reply('❌ Категория не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Удаляем все транзакции этой категории для всей группы
  const result = db.prepare(`
    DELETE FROM transactions
    WHERE category_id = ?
    AND user_id IN (${memberIds.map(() => '?').join(',')})
  `).run(categoryId, ...memberIds);
  
  const typeIcon = category.type === 'income' ? '💰' : '💸';
  
  ctx.reply(`✅ <b>Категория очищена!</b>\n\n${typeIcon} <b>${category.name}</b>\n\n🗑️ Удалено транзакций: <b>${result.changes}</b>\n👥 У всех участников группы`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Посмотреть отчет', callback_data: 'view_report' }],
        [{ text: '🗑️ Очистить еще', callback_data: 'clear_by_category' }],
        [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Удаление конкретной транзакции
bot.action('delete_transaction', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  const transactions = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.user_id IN (${memberIds.map(() => '?').join(',')})
    ORDER BY t.created_at DESC
    LIMIT 10
  `).all(...memberIds);
  
  if (transactions.length === 0) {
    return ctx.reply('🗑️ <b>Удаление транзакции</b>\n\n❌ Транзакций нет', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'clear_history' }]
        ]
      }
    });
  }
  
  let message = '🗑️ <b>Выберите транзакцию для удаления:</b>\n\n';
  message += '📋 Показаны последние 10 записей:\n\n';
  
  const buttons = [];
  
  transactions.forEach(t => {
    const date = new Date(t.created_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
    const currencySymbol = t.currency === 'UAH' ? '₴' : '$';
    const typeIcon = t.type === 'income' ? '💰' : '💸';
    
    const label = `${typeIcon} ${t.amount.toFixed(0)}${currencySymbol} - ${t.category_name}${t.note ? ' - ' + t.note.substring(0, 15) : ''} (${date})`;
    buttons.push([{ 
      text: label, 
      callback_data: `del_trans_${t.id}` 
    }]);
  });
  
  buttons.push([{ text: '🔙 Назад', callback_data: 'clear_history' }]);
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: buttons
    }
  });
});

// Подтверждение удаления транзакции
bot.action(/^del_trans_(\d+)$/, (ctx) => {
  const transactionId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const transaction = db.prepare(`
    SELECT t.*, c.name as category_name, u.first_name as user_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN users u ON t.user_id = u.user_id
    WHERE t.id = ?
  `).get(transactionId);
  
  if (!transaction) {
    return ctx.reply('❌ Транзакция не найдена');
  }
  
  const date = new Date(transaction.created_at).toLocaleDateString('ru-RU');
  const currencySymbol = transaction.currency === 'UAH' ? '₴' : '$';
  const currencyFlag = transaction.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
  const typeIcon = transaction.type === 'income' ? '💰' : '💸';
  const typeText = transaction.type === 'income' ? 'Доход' : 'Расход';
  
  let message = `⚠️ <b>Удалить транзакцию?</b>\n\n`;
  message += `${typeIcon} <b>${typeText}</b>\n`;
  message += `${currencyFlag} <b>${transaction.amount.toFixed(2)}${currencySymbol}</b>\n`;
  message += `📁 ${transaction.category_name}\n`;
  if (transaction.note) message += `📝 ${transaction.note}\n`;
  message += `👤 ${transaction.user_name}\n`;
  message += `📅 ${date}`;
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Да, удалить', callback_data: `confirm_del_trans_${transactionId}` },
          { text: '❌ Отмена', callback_data: 'delete_transaction' }
        ]
      ]
    }
  });
});

// Выполнение удаления транзакции
bot.action(/^confirm_del_trans_(\d+)$/, (ctx) => {
  const transactionId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const transaction = db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId);
  if (!transaction) {
    return ctx.reply('❌ Транзакция уже удалена');
  }
  
  // Удаляем транзакцию
  const result = db.prepare('DELETE FROM transactions WHERE id = ?').run(transactionId);
  
  const currencySymbol = transaction.currency === 'UAH' ? '₴' : '$';
  
  ctx.reply(`✅ <b>Транзакция удалена!</b>\n\n💰 Сумма: <b>${transaction.amount.toFixed(2)}${currencySymbol}</b>`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Посмотреть отчет', callback_data: 'view_report' }],
        [{ text: '🗑️ Удалить еще', callback_data: 'delete_transaction' }],
        [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

bot.action('confirm_clear', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  try {
    // Получаем группу пользователя
    const groupId = getOrCreateUserGroup(user.id);
    
    if (groupId) {
      const members = getGroupMembers(groupId);
      const memberIds = members.map(m => m.user_id);
      
      console.log(`Clearing history for group ${groupId} with ${members.length} members`);
      
      // Очищаем ВСЮ группу (совместный бюджет)
      
      // 1. Удаляем бюджеты из ТЕКУЩЕЙ группы
      const budgetsResult = db.prepare('DELETE FROM category_budgets WHERE group_id = ?').run(groupId);
      console.log(`Deleted ${budgetsResult.changes} budgets from current group ${groupId}`);
      
      // 2. Удаляем ВСЕ осиротевшие бюджеты (из старых удаленных групп)
      const orphanedBudgets = db.prepare(`
        DELETE FROM category_budgets 
        WHERE group_id NOT IN (SELECT id FROM groups)
      `).run();
      console.log(`Deleted ${orphanedBudgets.changes} orphaned budgets from deleted groups`);
      
      // 3. Удаляем ВСЕ транзакции ВСЕХ участников группы
      if (memberIds.length > 0) {
        const transResult = db.prepare(`DELETE FROM transactions WHERE user_id IN (${memberIds.map(() => '?').join(',')})`).run(...memberIds);
        console.log(`Deleted ${transResult.changes} transactions`);
      }
      
      // 4. Удаляем все приглашения созданные любым участником группы
      if (memberIds.length > 0) {
        const invResult = db.prepare(`DELETE FROM invitations WHERE created_by IN (${memberIds.map(() => '?').join(',')})`).run(...memberIds);
        console.log(`Deleted ${invResult.changes} invitations`);
      }
      
      // 5. Удаляем настройки ВСЕХ участников
      if (memberIds.length > 0) {
        const settingsResult = db.prepare(`DELETE FROM user_settings WHERE user_id IN (${memberIds.map(() => '?').join(',')})`).run(...memberIds);
        console.log(`Deleted ${settingsResult.changes} user settings`);
      }
      
      // 6. Удаляем ВСЕХ участников из группы
      const membersResult = db.prepare('DELETE FROM group_members WHERE group_id = ?').run(groupId);
      console.log(`Deleted ${membersResult.changes} group members`);
      
      // 7. Удаляем саму группу
      const groupResult = db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
      console.log(`Deleted group ${groupId}: ${groupResult.changes} rows affected`);
      
      // Показываем сообщение
      const memberNames = members.map(m => m.first_name || m.username || 'Пользователь').join(', ');
      
      const totalBudgets = budgetsResult.changes + orphanedBudgets.changes;
      
      ctx.reply(`🗑️ <b>История группы полностью очищена!</b>\n\n👥 <b>Участники:</b> ${memberNames}\n\n✅ <b>Удалено для ВСЕХ:</b>\n• Транзакции: все\n• Бюджеты: ${totalBudgets} шт. (${budgetsResult.changes} текущих + ${orphanedBudgets.changes} старых)\n• Группа удалена\n• Приглашения: все\n\n💡 Теперь каждый участник начинает с чистого листа!`, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
          ]
        }
      });
    } else {
      // На всякий случай - если группа не найдена
      db.prepare('DELETE FROM transactions WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM invitations WHERE created_by = ?').run(user.id);
      
      ctx.reply('🗑️ <b>История очищена!</b>\n\n✅ Удалено:\n• Транзакции\n• Приглашения', {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
          ]
        }
      });
    }
  } catch (error) {
    console.error('Error clearing history:', error);
    ctx.reply('❌ Ошибка при очистке истории. Попробуйте еще раз.', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
        ]
      }
    });
  }
});

bot.action('cancel_operation', (ctx) => {
  if (ctx.from) clearUserState(ctx.from.id);
  ctx.session = {};
  ctx.reply('🎯 <b>Выберите действие:</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '💰 Доход', callback_data: 'add_income' },
          { text: '💸 Расход', callback_data: 'add_expense' }
        ],
        [
          { text: '📊 Отчет', callback_data: 'view_report' },
          { text: '💼 Бюджеты', callback_data: 'manage_budgets' }
        ],
        [
          { text: '📝 История транзакций', callback_data: 'view_history' }
        ],
        [
          { text: '💱 Конвертация валют', callback_data: 'currency_conversion' }
        ],
        [
          { text: '👥 Пригласить пользователя', callback_data: 'invite_user' },
          { text: '⚙️ Управление', callback_data: 'manage_invites' }
        ],
        [
          { text: '🗑️ Очистить историю', callback_data: 'clear_history' }
        ]
      ]
    },
    parse_mode: 'HTML'
  });
});

// Управление бюджетами
bot.action('manage_budgets', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  // Создаем группу автоматически, если её нет
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: не удалось создать группу');
  
  ctx.reply('💼 <b>Управление бюджетами</b>\n\nВыберите валюту для установки бюджета:', {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🇺🇦 Гривна (₴)', callback_data: 'set_budget_UAH' },
          { text: '🇺🇸 Доллар ($)', callback_data: 'set_budget_USD' }
        ],
        [
          { text: '👁️ Просмотр бюджетов', callback_data: 'view_budgets' }
        ],
        [
          { text: '🔙 Назад', callback_data: 'cancel_operation' }
        ]
      ]
    }
  });
});

// Просмотр бюджетов
bot.action('view_budgets', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  // Создаем группу автоматически, если её нет
  const groupId = getOrCreateUserGroup(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: не удалось создать группу');
  
  const budgets = db.prepare(`
    SELECT cb.*, c.name as category_name, c.type
    FROM category_budgets cb
    JOIN categories c ON cb.category_id = c.id
    WHERE cb.group_id = ?
    ORDER BY c.type, c.name
  `).all(groupId);
  
  if (budgets.length === 0) {
    return ctx.reply('💼 <b>Бюджеты</b>\n\n❌ Бюджеты еще не установлены.\n\nИспользуйте "Установить бюджет" чтобы добавить лимиты на категории.', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '➕ Установить бюджет', callback_data: 'manage_budgets' }],
          [{ text: '🔙 Назад', callback_data: 'cancel_operation' }]
        ]
      }
    });
  }
  
  let message = '💼 <b>Управление бюджетами</b>\n\n';
  message += '📋 Выберите категорию для управления:\n\n';
  
  const buttons = [];
  
  budgets.forEach(b => {
    const currencySymbol = b.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = b.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    message += `${currencyFlag} <b>${b.category_name}</b>: ${b.amount.toFixed(2)}${currencySymbol}\n`;
    
    // Добавляем кнопку для управления этим бюджетом
    buttons.push([{ 
      text: `🗑️ Очистить "${b.category_name}"`, 
      callback_data: `clear_budget_${b.id}` 
    }]);
  });
  
  buttons.push([{ text: '➕ Добавить бюджет', callback_data: 'manage_budgets' }]);
  buttons.push([{ text: '🔙 Назад', callback_data: 'cancel_operation' }]);
  
  ctx.reply(message, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: buttons
    }
  });
});

// Очистка бюджета по категории
bot.action(/^clear_budget_(\d+)$/, (ctx) => {
  const budgetId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getUserGroupId(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  // Получаем информацию о бюджете
  const budget = db.prepare(`
    SELECT cb.*, c.name as category_name
    FROM category_budgets cb
    JOIN categories c ON cb.category_id = c.id
    WHERE cb.id = ? AND cb.group_id = ?
  `).get(budgetId, groupId);
  
  if (!budget) {
    return ctx.reply('❌ Бюджет не найден');
  }
  
  const currencySymbol = budget.currency === 'UAH' ? '₴' : '$';
  
  ctx.reply(`🗑️ <b>Очистка категории "${budget.category_name}"</b>\n\n💼 Бюджет: ${budget.amount.toFixed(2)}${currencySymbol}\n\nВыберите действие:`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '🗑️ Очистить только транзакции', callback_data: `clear_trans_${budgetId}` }],
        [{ text: '❌ Удалить бюджет и транзакции', callback_data: `delete_budget_${budgetId}` }],
        [{ text: '🔙 Назад', callback_data: 'view_budgets' }]
      ]
    }
  });
});

// Очистить только транзакции категории
bot.action(/^clear_trans_(\d+)$/, (ctx) => {
  const budgetId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getUserGroupId(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  // Получаем информацию о бюджете
  const budget = db.prepare(`
    SELECT cb.*, c.name as category_name
    FROM category_budgets cb
    JOIN categories c ON cb.category_id = c.id
    WHERE cb.id = ? AND cb.group_id = ?
  `).get(budgetId, groupId);
  
  if (!budget) {
    return ctx.reply('❌ Бюджет не найден');
  }
  
  // Получаем всех членов группы
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Удаляем транзакции по этой категории и валюте для всей группы
  const result = db.prepare(`
    DELETE FROM transactions 
    WHERE category_id = ? 
    AND currency = ?
    AND user_id IN (${memberIds.map(() => '?').join(',')})
  `).run(budget.category_id, budget.currency, ...memberIds);
  
  const currencySymbol = budget.currency === 'UAH' ? '₴' : '$';
  
  ctx.reply(`✅ <b>Транзакции очищены!</b>\n\n📁 Категория: <b>${budget.category_name}</b>\n🗑️ Удалено транзакций: <b>${result.changes}</b>\n\n💼 Бюджет ${budget.amount.toFixed(2)}${currencySymbol} сохранен`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Посмотреть отчет', callback_data: 'view_report' }],
        [{ text: '💼 К бюджетам', callback_data: 'view_budgets' }],
        [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Удалить бюджет и транзакции
bot.action(/^delete_budget_(\d+)$/, (ctx) => {
  const budgetId = parseInt(ctx.match[1]);
  const user = getOrCreateUser(ctx);
  if (!user) return;
  
  const groupId = getUserGroupId(user.id);
  if (!groupId) return ctx.reply('❌ Ошибка: группа не найдена');
  
  // Получаем информацию о бюджете
  const budget = db.prepare(`
    SELECT cb.*, c.name as category_name
    FROM category_budgets cb
    JOIN categories c ON cb.category_id = c.id
    WHERE cb.id = ? AND cb.group_id = ?
  `).get(budgetId, groupId);
  
  if (!budget) {
    return ctx.reply('❌ Бюджет не найден');
  }
  
  // Получаем всех членов группы
  const members = getGroupMembers(groupId);
  const memberIds = members.map(m => m.user_id);
  
  // Удаляем транзакции по этой категории и валюте
  const transResult = db.prepare(`
    DELETE FROM transactions 
    WHERE category_id = ? 
    AND currency = ?
    AND user_id IN (${memberIds.map(() => '?').join(',')})
  `).run(budget.category_id, budget.currency, ...memberIds);
  
  // Удаляем бюджет
  db.prepare('DELETE FROM category_budgets WHERE id = ?').run(budgetId);
  
  ctx.reply(`✅ <b>Категория полностью очищена!</b>\n\n📁 Категория: <b>${budget.category_name}</b>\n🗑️ Удалено транзакций: <b>${transResult.changes}</b>\n❌ Бюджет удален`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📊 Посмотреть отчет', callback_data: 'view_report' }],
        [{ text: '💼 К бюджетам', callback_data: 'view_budgets' }],
        [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Установка бюджета для UAH
bot.action('set_budget_UAH', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'choose_budget_category', currency: 'UAH' });
  
  const expenseCategories = db.prepare(`
    SELECT id, name FROM categories WHERE type = 'expense' ORDER BY name
  `).all();
  
  const buttons = expenseCategories.map(cat => 
    [{ text: cat.name, callback_data: `budget_category_${cat.id}` }]
  );
  buttons.push([{ text: '❌ Отмена', callback_data: 'cancel_operation' }]);
  
  ctx.reply('🇺🇦 <b>Выберите категорию для установки бюджета в гривнах:</b>', {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: buttons }
  });
});

// Установка бюджета для USD
bot.action('set_budget_USD', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'choose_budget_category', currency: 'USD' });
  
  const expenseCategories = db.prepare(`
    SELECT id, name FROM categories WHERE type = 'expense' ORDER BY name
  `).all();
  
  const buttons = expenseCategories.map(cat => 
    [{ text: cat.name, callback_data: `budget_category_${cat.id}` }]
  );
  buttons.push([{ text: '❌ Отмена', callback_data: 'cancel_operation' }]);
  
  ctx.reply('🇺🇸 <b>Выберите категорию для установки бюджета в долларах:</b>', {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: buttons }
  });
});

// Обработчик выбора категории для бюджета
bot.action(/^budget_category_(\d+)$/, (ctx) => {
  const userId = ctx.from.id;
  const categoryId = parseInt(ctx.match[1]);
  const userState = getUserState(userId);
  
  if (!userState || !userState.currency) {
    return ctx.reply('❌ Ошибка: выберите валюту заново');
  }
  
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) {
    return ctx.reply('❌ Категория не найдена');
  }
  
  userState.categoryId = categoryId;
  userState.step = 'enter_budget_amount';
  setUserState(userId, userState);
  
  const currencySymbol = userState.currency === 'UAH' ? '₴' : '$';
  const currencyFlag = userState.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
  
  ctx.reply(`${currencyFlag} <b>${category.name}</b>\n\nВведите бюджет на месяц (${currencySymbol}):`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Обработчики выбора валюты
bot.action('currency_UAH_income', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'choose_category', type: 'income', currency: 'UAH', isShared: false });
  ctx.reply('🇺🇦 <b>Выбери категорию дохода ₴:</b>', { 
    reply_markup: getCategoryInlineButtons('income'),
    parse_mode: 'HTML' 
  });
});

bot.action('currency_USD_income', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'choose_category', type: 'income', currency: 'USD', isShared: false });
  ctx.reply('🇺🇸 <b>Выбери категорию дохода $:</b>', { 
    reply_markup: getCategoryInlineButtons('income'),
    parse_mode: 'HTML' 
  });
});

// Обработчики выбора категории
bot.action(/^category_(\d+)$/, (ctx) => {
  const userId = ctx.from.id;
  const categoryId = parseInt(ctx.match[1]);
  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  
  if (!category) {
    ctx.reply('❌ Категория не найдена');
    return;
  }
  
  // Получаем текущее состояние пользователя
  const userState = getUserState(userId);
  
  // Обновляем состояние
  userState.categoryId = categoryId;
  userState.step = 'enter_amount';
  setUserState(userId, userState);
  
  const currencySymbol = userState.currency === 'UAH' ? '₴' : '$';
  const currencyFlag = userState.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
  
  ctx.reply(`${currencyFlag} <b>${category.name} ${currencySymbol}</b>\n\nВведите сумму:`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Обработчики конвертации валют
bot.action('convert_UAH_to_USD', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'convert_from', fromCurrency: 'UAH', toCurrency: 'USD' });
  ctx.reply('🇺🇦 <b>Конвертация: Гривны → Доллары</b>\n\nВведите сумму в гривнах:', {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

bot.action('convert_USD_to_UAH', (ctx) => {
  const userId = ctx.from.id;
  setUserState(userId, { step: 'convert_from', fromCurrency: 'USD', toCurrency: 'UAH' });
  ctx.reply('🇺🇸 <b>Конвертация: Доллары → Гривны</b>\n\nВведите сумму в долларах:', {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
      ]
    }
  });
});

// Обработчик пропуска комментария
bot.action('skip_comment', (ctx) => {
  try {
    const user = getOrCreateUser(ctx);
    if (!user) return;

    const userId = user.id;
    const userState = getUserState(userId);

    if (!userState || !userState.type || !userState.categoryId || !userState.amount || !userState.currency) {
      console.error('Missing user state data in skip_comment:', userState);
      ctx.reply('❌ Сессия потеряна. Начните заново с /start', {
        reply_markup: {
          inline_keyboard: [
            [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
          ]
        }
      });
      return;
    }

    const { type, categoryId, amount, currency } = userState;
    
    const category = db.prepare('SELECT name FROM categories WHERE id = ?').get(categoryId);
    
    if (!category) {
      console.error('Category not found in skip_comment:', categoryId);
      ctx.reply('❌ Категория не найдена. Начните заново с /start', {
        reply_markup: {
          inline_keyboard: [
            [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
          ]
        }
      });
      clearUserState(userId);
      return;
    }
    
    db.prepare(`
      INSERT INTO transactions (user_id, type, category_id, amount, currency, is_shared)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(user.id, type, categoryId, amount, currency, 0);

    const currencySymbol = currency === 'UAH' ? '₴' : '$';
    const currencyFlag = currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    ctx.reply(`✅ <b>${type === 'income' ? 'Доход' : 'Расход'} добавлен!</b>\n\n${currencyFlag} <b>${category.name}</b>\n💰 Сумма: <b>${amount}${currencySymbol}</b>`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
        ]
      }
    });

    clearUserState(userId);
  } catch (error) {
    console.error('Error in skip_comment handler:', error);
    console.error('User state:', getUserState(ctx.from.id));
    ctx.reply('❌ Ошибка при сохранении. Попробуйте начать заново с /start', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
        ]
      }
    });
    if (ctx.from) clearUserState(ctx.from.id);
  }
});

// Обработка текстовых сообщений
bot.on('text', (ctx) => {
  const user = getOrCreateUser(ctx);
  if (!user) return;

  if (ctx.session?.step === 'choose_category') {
    // Проверяем, является ли ввод числом
    const amount = parseFloat(ctx.message.text);
    if (!isNaN(amount) && amount > 0) {
      // Автоматически выбираем первую доступную категорию
      const categories = db.prepare(`
        SELECT id FROM categories 
        WHERE type = ? 
        ORDER BY name
        LIMIT 1
      `).all(ctx.session.type);
      
      if (categories.length > 0) {
        ctx.session.categoryId = categories[0].id;
        ctx.session.amount = amount;
        ctx.session.step = 'enter_comment';
        
        const category = db.prepare('SELECT name FROM categories WHERE id = ?').get(categories[0].id);
        const currencySymbol = ctx.session.currency === 'UAH' ? '₴' : '$';
        const currencyFlag = ctx.session.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
        
        ctx.reply(`${currencyFlag} <b>${category.name} ${currencySymbol}</b>\n💰 Сумма: <b>${amount}${currencySymbol}</b>\n\nВведите комментарий (или нажмите "Пропустить"):`, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: '⏭️ Пропустить', callback_data: 'skip_comment' }],
              [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
            ]
          }
        });
        return;
      }
    }
    
    ctx.reply('Пожалуйста, выбери категорию из списка выше.');
    return;
  }

  const userId = user.id;
  const userState = getUserState(userId);
  
  // Обработка ввода бюджета
  if (userState?.step === 'enter_budget_amount') {
    const amount = parseFloat(ctx.message.text);
    if (isNaN(amount) || amount <= 0) {
      ctx.reply('❌ Введите корректную сумму (больше 0)');
      return;
    }
    
    // Создаем группу автоматически, если её нет
    const groupId = getOrCreateUserGroup(userId);
    if (!groupId) {
      ctx.reply('❌ Ошибка: не удалось создать группу');
      clearUserState(userId);
      return;
    }
    
    const { categoryId, currency } = userState;
    
    try {
      // Сохраняем или обновляем бюджет
      db.prepare(`
        INSERT INTO category_budgets (group_id, category_id, amount, currency)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(group_id, category_id, currency) 
        DO UPDATE SET amount = excluded.amount
      `).run(groupId, categoryId, amount, currency);
      
      const category = db.prepare('SELECT name FROM categories WHERE id = ?').get(categoryId);
      const currencySymbol = currency === 'UAH' ? '₴' : '$';
      const currencyFlag = currency === 'UAH' ? '🇺🇦' : '🇺🇸';
      
      ctx.reply(`✅ <b>Бюджет установлен!</b>\n\n${currencyFlag} <b>${category.name}</b>\n💼 Бюджет: <b>${amount}${currencySymbol}</b>/месяц\n\n📊 Теперь в отчете будет отображаться прогресс по этой категории.`, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '➕ Установить еще', callback_data: 'manage_budgets' }],
            [{ text: '📊 Посмотреть отчет', callback_data: 'view_report' }],
            [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
          ]
        }
      });
      
      clearUserState(userId);
    } catch (error) {
      console.error('Error setting budget:', error);
      ctx.reply('❌ Ошибка при установке бюджета');
      clearUserState(userId);
    }
    return;
  }
  
  if (userState?.step === 'enter_amount') {
    const amount = parseFloat(ctx.message.text);
    if (isNaN(amount) || amount <= 0) {
      ctx.reply('❌ Введите корректную сумму (больше 0)');
      return;
    }
    
    userState.amount = amount;
    userState.step = 'enter_comment';
    setUserState(userId, userState);
    
    const category = db.prepare('SELECT name FROM categories WHERE id = ?').get(userState.categoryId);
    const currencySymbol = userState.currency === 'UAH' ? '₴' : '$';
    const currencyFlag = userState.currency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    ctx.reply(`${currencyFlag} <b>${category.name} ${currencySymbol}</b>\n💰 Сумма: <b>${amount}${currencySymbol}</b>\n\nВведите комментарий (или нажмите "Пропустить"):`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '⏭️ Пропустить', callback_data: 'skip_comment' }],
          [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
        ]
      }
    });
    return;
  }

  if (userState?.step === 'enter_comment') {
    try {
      const { type, categoryId, amount, currency } = userState;
      
      if (!type || !categoryId || !amount || !currency) {
        console.error('Missing user state data:', userState);
        ctx.reply('❌ Сессия потеряна. Начните заново с /start');
        clearUserState(userId);
        return;
      }
      
      const category = db.prepare('SELECT name FROM categories WHERE id = ?').get(categoryId);
      
      if (!category) {
        console.error('Category not found:', categoryId);
        ctx.reply('❌ Категория не найдена. Начните заново с /start');
        clearUserState(userId);
        return;
      }
      
      db.prepare(`
        INSERT INTO transactions (user_id, type, category_id, amount, currency, note, is_shared)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(user.id, type, categoryId, amount, currency, ctx.message.text, 0);

      const currencySymbol = currency === 'UAH' ? '₴' : '$';
      const currencyFlag = currency === 'UAH' ? '🇺🇦' : '🇺🇸';
      
      ctx.reply(`✅ <b>${type === 'income' ? 'Доход' : 'Расход'} добавлен!</b>\n\n${currencyFlag} <b>${category.name}</b>\n💰 Сумма: <b>${amount}${currencySymbol}</b>\n📝 Комментарий: <b>${ctx.message.text}</b>`, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
          ]
        }
      });

      clearUserState(userId);
      return;
    } catch (error) {
      console.error('Error in enter_comment handler:', error);
      ctx.reply('❌ Ошибка при сохранении. Попробуйте еще раз или начните с /start');
      clearUserState(userId);
      return;
    }
  }

  // Обработка конвертации валют - шаг 1: ввод исходной суммы
  if (userState?.step === 'convert_from') {
    const amount = parseFloat(ctx.message.text);
    if (isNaN(amount) || amount <= 0) {
      ctx.reply('❌ Введите корректную сумму (больше 0)');
      return;
    }
    
    userState.fromAmount = amount;
    userState.step = 'convert_to';
    setUserState(userId, userState);
    
    const fromSymbol = userState.fromCurrency === 'UAH' ? '₴' : '$';
    const toSymbol = userState.toCurrency === 'UAH' ? '₴' : '$';
    const fromFlag = userState.fromCurrency === 'UAH' ? '🇺🇦' : '🇺🇸';
    const toFlag = userState.toCurrency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    ctx.reply(`${fromFlag} <b>Сумма: ${amount}${fromSymbol}</b>\n\n${toFlag} Введите сумму, которую вы получили (${toSymbol}):`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '❌ Отмена', callback_data: 'cancel_operation' }]
        ]
      }
    });
    return;
  }

  // Обработка конвертации валют - шаг 2: ввод конечной суммы
  if (userState?.step === 'convert_to') {
    const toAmount = parseFloat(ctx.message.text);
    if (isNaN(toAmount) || toAmount <= 0) {
      ctx.reply('❌ Введите корректную сумму (больше 0)');
      return;
    }
    
    const { fromCurrency, toCurrency, fromAmount } = userState;
    
    // Добавляем транзакции для конвертации
    const fromCategory = db.prepare(`
      SELECT id FROM categories 
      WHERE type = 'expense' AND name = 'Конвертация валют'
    `).get();
    
    const toCategory = db.prepare(`
      SELECT id FROM categories 
      WHERE type = 'income' AND name = 'Конвертация валют'
    `).get();
    
    if (fromCategory && toCategory) {
      // Списание с исходной валюты
      db.prepare(`
        INSERT INTO transactions (user_id, type, category_id, amount, currency, note, is_shared)
        VALUES (?, 'expense', ?, ?, ?, ?, 0)
      `).run(user.id, fromCategory.id, fromAmount, fromCurrency, `Конвертация в ${toCurrency}`);
      
      // Зачисление в целевую валюту
      db.prepare(`
        INSERT INTO transactions (user_id, type, category_id, amount, currency, note, is_shared)
        VALUES (?, 'income', ?, ?, ?, ?, 0)
      `).run(user.id, toCategory.id, toAmount, toCurrency, `Конвертация из ${fromCurrency}`);
    }
    
    const fromSymbol = fromCurrency === 'UAH' ? '₴' : '$';
    const toSymbol = toCurrency === 'UAH' ? '₴' : '$';
    const fromFlag = fromCurrency === 'UAH' ? '🇺🇦' : '🇺🇸';
    const toFlag = toCurrency === 'UAH' ? '🇺🇦' : '🇺🇸';
    
    ctx.reply(`✅ <b>Конвертация выполнена!</b>\n\n${fromFlag} Списано: <b>${fromAmount}${fromSymbol}</b>\n${toFlag} Зачислено: <b>${toAmount}${toSymbol}</b>`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔙 Главное меню', callback_data: 'cancel_operation' }]
        ]
      }
    });

    clearUserState(userId);
    return;
  }

  // Если не обработано, показываем главное меню
  ctx.reply('🎯 <b>Выберите действие:</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '💰 Доход', callback_data: 'add_income' },
          { text: '💸 Расход', callback_data: 'add_expense' }
        ],
        [
          { text: '📊 Отчет', callback_data: 'view_report' },
          { text: '📁 Категории', callback_data: 'view_categories' }
        ],
        [
          { text: '💱 Конвертация валют', callback_data: 'currency_conversion' }
        ],
        [
          { text: '👥 Пригласить пользователя', callback_data: 'invite_user' },
          { text: '⚙️ Управление', callback_data: 'manage_invites' }
        ],
        [
          { text: '🗑️ Очистить историю', callback_data: 'clear_history' }
        ]
      ]
    },
    parse_mode: 'HTML'
  });
});

// Обработка ошибок
bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  console.error('Error stack:', err.stack);
  console.error('Update:', JSON.stringify(ctx.update, null, 2));
  
  try {
    ctx.reply('❌ Произошла ошибка. Попробуйте начать заново с /start', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🚀 Начать заново', callback_data: 'cancel_operation' }]
        ]
      }
    });
  } catch (replyError) {
    console.error('Failed to send error message:', replyError);
  }
});

// Маршруты для веб-сервера
app.get('/', (req, res) => {
  res.json({
    status: 'Bot is running!',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString()
  });
});

// Webhook для Telegram (если используется)
app.use(bot.webhookCallback('/webhook'));

// Keep-alive для предотвращения sleep на Render
let keepAliveInterval;
if (process.env.RENDER) {
  keepAliveInterval = setInterval(() => {
    fetch(`http://localhost:${PORT}/health`)
      .catch(err => console.log('Keep-alive ping failed:', err.message));
  }, 300000); // Каждые 5 минут
}

// Запуск сервера
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`🤖 Bot is ready!`);
});

// Определяем режим работы (webhook для продакшена, polling для локальной разработки)
const isProduction = process.env.NODE_ENV === 'production' || process.env.RENDER;
const webhookDomain = process.env.WEBHOOK_DOMAIN; // Например: https://your-app.onrender.com

if (isProduction && webhookDomain) {
  // Webhook режим для Render
  console.log('🌐 Starting bot in WEBHOOK mode...');
  
  bot.telegram.setWebhook(`${webhookDomain}/webhook`).then(() => {
    console.log('✅ Webhook set successfully!');
    console.log(`📡 Webhook URL: ${webhookDomain}/webhook`);
  }).catch((err) => {
    console.error('❌ Failed to set webhook:', err);
  });
} else {
  // Polling режим для локальной разработки
  console.log('🔄 Starting bot in POLLING mode (local development)...');
  
  bot.launch({
    polling: {
      timeout: 30,
      limit: 100,
      allowedUpdates: ['message', 'callback_query']
    }
  }).then(() => {
    console.log('✅ Bot started successfully in polling mode!');
  }).catch(async (err) => {
    console.error('❌ Bot failed to start:', err);
    console.log('Attempting to restart bot in 5 seconds...');
    await bot.stop();
    setTimeout(() => {
      console.log('Restarting bot...');
      bot.launch({
        polling: {
          timeout: 30,
          limit: 100,
          allowedUpdates: ['message', 'callback_query']
        }
      });
    }, 5000);
  });
}

// Graceful shutdown
process.once('SIGINT', () => {
  console.log('Received SIGINT, stopping bot...');
  bot.stop('SIGINT');
  process.exit(0);
});

process.once('SIGTERM', () => {
  console.log('Received SIGTERM, stopping bot...');
  bot.stop('SIGTERM');
  process.exit(0);
});

// Обработка необработанных исключений
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  bot.stop();
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

