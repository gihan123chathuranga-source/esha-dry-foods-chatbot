const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

const defaultSettings = {
  safety_limits: {
    daily_limit: 50,
    hourly_limit: 15,
    min_interval_seconds: 15,
    max_campaign_size: 50,
    consecutive_failure_threshold: 3,
    dedupe_window_minutes: 60,
    prevent_concurrent_campaigns: true
  },
  automation_welcome: {
    enabled: false,
    message: 'Hello {{name}}, welcome! Thank you for opting in to updates from us. Reply STOP anytime to opt out.'
  },
  automation_business_hours: {
    enabled: false,
    timezone: 'UTC',
    start_time: '09:00',
    end_time: '18:00',
    active_days: [1, 2, 3, 4, 5],
    cooldown_minutes: 120,
    after_hours_message: 'Hi {{name}}, thanks for reaching out! Our team is currently offline. We will reply as soon as we return.'
  },
  automation_inbound_policy: {
    reply_to_unregistered_inbound: false
  },
  backup_config: {
    auto_backup_enabled: true,
    retention_count: 10
  }
};

const templates = [
  {
    name: 'Welcome Greeting',
    category: 'welcome',
    content: 'Hello {{name}}, welcome! Thank you for subscribing to our updates. Reply STOP anytime to unsubscribe.'
  },
  {
    name: 'Order Confirmation',
    category: 'order_confirmation',
    content: 'Hi {{name}}, your order #{{order_id}} has been confirmed! Amount: {{amount}}. Status: {{status}}. Thank you for choosing us.'
  },
  {
    name: 'Appointment Reminder',
    category: 'appointment_reminder',
    content: 'Hello {{name}}, friendly reminder about your appointment on {{date}} at {{time}}. Reply CONFIRM or contact support if you need to reschedule.'
  },
  {
    name: 'Support Ticket Update',
    category: 'support',
    content: 'Hi {{name}}, regarding your support inquiry #{{ticket_id}}: {{summary}}. Reply here if you need further assistance.'
  }
];

const rules = [
  {
    name: 'Support Help Keyword',
    triggerType: 'support',
    keywords: ['help', 'support', 'agent', 'issue'],
    responseTemplate: 'Hi {{name}}, our support team received your message. Please share your order or ticket number and an agent will respond shortly.'
  },
  {
    name: 'Order Status Inquiry',
    triggerType: 'order_inquiry',
    keywords: ['order status', 'track order', 'where is my order'],
    responseTemplate: 'Hello {{name}}, to check your order status please reply with your Order ID (e.g. ORD-1024) and our team will update you.'
  }
];

async function seed() {
  await prisma.$transaction(async (transaction) => {
    for (const [key, value] of Object.entries(defaultSettings)) {
      await transaction.setting.upsert({
        where: { key },
        create: { key, value: JSON.stringify(value) },
        update: {}
      });
    }

    for (const template of templates) {
      await transaction.template.upsert({
        where: { name: template.name },
        create: template,
        update: {}
      });
    }

    for (const rule of rules) {
      const existing = await transaction.automationRule.findFirst({
        where: { name: rule.name }
      });
      if (!existing) {
        await transaction.automationRule.create({ data: rule });
      }
    }
  });
}

seed()
  .catch((error) => {
    console.error('Prisma seed failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
