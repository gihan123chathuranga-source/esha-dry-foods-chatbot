const backupService = require('../src/services/backupService');

async function main() {
  const backup = await backupService.createBackup('manual CLI');
  console.log(JSON.stringify({ status: 'created', backup }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`PostgreSQL backup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main };
