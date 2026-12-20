import { setPassword } from './auth.ts';
import { createBackup } from './backup.ts';
import { ensureDirs } from './config.ts';
import { loadKey, randomToken } from './crypto.ts';
import { all, get, initDb, run } from './db.ts';
import { saveSettings } from './settings.ts';

const [command, arg] = process.argv.slice(2);
ensureDirs();
loadKey();
initDb();
if (command === 'reset-password' && arg) {
  const u = get<{ id: number }>('SELECT id FROM users WHERE username = ?', arg);
  if (!u) { console.error(`There is no user called "${arg}".`); process.exit(1); }
  const password = randomToken(12);
  await setPassword(u.id, password);
  run('UPDATE users SET disabled = 0 WHERE id = ?', u.id);
  console.log(`New password for ${arg}: ${password}`);
} else if (command === 'enable-local-login') {
  saveSettings('oidc', { disableLocalLogin: false });
  console.log('Password sign-in is on again.');
} else if (command === 'users') {
  console.table(all('SELECT id, username, role, disabled FROM users'));
} else if (command === 'backup') {
  console.log(createBackup());
} else {
  console.log('Usage: curatarr <users | reset-password USERNAME | enable-local-login | backup>');
  process.exitCode = command ? 1 : 0;
}
