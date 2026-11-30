'use strict';
// Usage: node set-password.js "your-staff-password"
// Prints the ADMIN_PASS_HASH line to paste into .env (salt:hash, scrypt).
const crypto = require('crypto');
const pw = process.argv[2];
if (!pw) { console.error('Usage: node set-password.js "password"'); process.exit(1); }
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(pw, salt, 64);
console.log('ADMIN_PASS_HASH=' + salt.toString('hex') + ':' + hash.toString('hex'));
