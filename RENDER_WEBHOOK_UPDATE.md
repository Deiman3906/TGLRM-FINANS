# 🔧 Обновление бота на Render (переход на Webhook)

## 🎯 Что изменилось?

Бот теперь автоматически использует:
- **Webhook** на Render (продакшн) — **бот всегда готов отвечать**
- **Polling** локально (для разработки)

Это решает проблему "засыпания" бота на Render Free Plan.

---

## 📋 Шаг 1: Загрузи обновленный код на GitHub

### Если Git уже настроен:

```bash
cd C:\Users\Admin\OneDrive\Desktop\telegram.bot
git add .
git commit -m "Switch to webhook mode for Render"
git push origin main
```

### Если Git НЕ настроен:

```bash
cd C:\Users\Admin\OneDrive\Desktop\telegram.bot
git init
git add .
git commit -m "Switch to webhook mode for Render"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/telegram-finance-bot.git
git push -u origin main
```

---

## 📋 Шаг 2: Настрой переменные окружения на Render

1. **Открой** [Render Dashboard](https://dashboard.render.com/)
2. **Выбери** свой сервис `telegram-finance-bot`
3. **Перейди** в раздел **"Environment"** (слева)
4. **Добавь** новую переменную:

   - **Key**: `WEBHOOK_DOMAIN`
   - **Value**: URL твоего сервиса на Render
   
   **Пример**: `https://telegram-finance-bot-xxxx.onrender.com`
   
   ⚠️ **Важно**: URL можно найти вверху дашборда, он выглядит как `https://ваше-имя.onrender.com`

5. **Нажми** "Save Changes"

### Должны быть следующие переменные:

| Key | Value |
|-----|-------|
| `BOT_TOKEN` | Ваш токен от BotFather |
| `NODE_ENV` | production |
| `WEBHOOK_DOMAIN` | https://your-app.onrender.com |
| `PORT` | 10000 |

---

## 📋 Шаг 3: Передеплой бота

1. В Render Dashboard нажми **"Manual Deploy"**
2. Выбери **"Deploy latest commit"**
3. Дождись завершения деплоя (2-3 минуты)

---

## 📋 Шаг 4: Проверь логи

1. Перейди в **"Logs"** в Render Dashboard
2. Ты должен увидеть:

```
🚀 Server running on port 10000
🤖 Bot is ready!
🌐 Starting bot in WEBHOOK mode...
✅ Webhook set successfully!
📡 Webhook URL: https://your-app.onrender.com/webhook
```

Если видишь эти сообщения — **всё работает!** ✅

---

## 🧪 Шаг 5: Протестируй бота

1. **Открой** бота в Telegram
2. **Отправь** `/start`
3. **Проверь**, что бот отвечает

### Важно:
- Бот теперь отвечает **мгновенно** даже после долгого простоя
- Можешь выключать компьютер — бот работает на Render 24/7

---

## 🔍 Решение проблем

### Ошибка: "Failed to set webhook"

**Причина**: Неправильный URL в `WEBHOOK_DOMAIN`

**Решение**:
1. Проверь, что URL начинается с `https://` (НЕ `http://`)
2. Проверь, что URL без `/` в конце
3. Правильно: `https://my-bot.onrender.com`
4. Неправильно: `https://my-bot.onrender.com/`

---

### Ошибка 409 Conflict

**Причина**: Бот запущен локально и на Render одновременно

**Решение**:
1. **Останови** бота локально (закрой терминал на своём ПК)
2. Подожди 1 минуту
3. Передеплой на Render

---

### Бот не отвечает

**Проверь:**

1. ✅ Переменная `WEBHOOK_DOMAIN` установлена правильно
2. ✅ Переменная `BOT_TOKEN` установлена
3. ✅ Бот НЕ запущен локально
4. ✅ В логах нет ошибок

---

## 📊 Как проверить что webhook работает?

Открой в браузере:
```
https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getWebhookInfo
```

Замени `<YOUR_BOT_TOKEN>` на свой токен.

**Должно быть:**
```json
{
  "ok": true,
  "result": {
    "url": "https://your-app.onrender.com/webhook",
    "has_custom_certificate": false,
    "pending_update_count": 0
  }
}
```

Если `"url"` пустой — webhook не установлен, проверь переменную `WEBHOOK_DOMAIN`.

---

## 🎉 Готово!

Теперь твой бот:
- ✅ Работает 24/7 на Render
- ✅ Не "засыпает"
- ✅ Отвечает мгновенно
- ✅ Работает даже когда твой компьютер выключен

---

## 💡 Локальная разработка

Когда запускаешь бота **локально** (на своём компьютере):

```bash
npm start
```

Бот автоматически использует **polling режим** (не webhook), так что всё работает как раньше!

---

## 🆘 Нужна помощь?

Если что-то не работает:
1. Проверь логи в Render Dashboard
2. Проверь все переменные окружения
3. Убедись что код загружен на GitHub
4. Проверь webhook через API Telegram

Удачи! 🚀



