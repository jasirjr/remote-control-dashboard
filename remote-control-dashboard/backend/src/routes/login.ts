import { Hono } from 'hono';
import crypto from 'crypto';
import { getDbConnection } from '../db';

const loginRoute = new Hono();

loginRoute.post('/', async (c) => {
  try {
    const { client, username, password } = await c.req.json();
    
    console.log(`\n--- [LOGIN ATTEMPT] ---`);
    console.log(`Client DB: ${client}, Username: ${username}`);

   if (
      typeof client !== 'string' ||
      !/^[a-zA-Z0-9_]+$/.test(client.trim()) ||
      typeof username !== 'string' ||
      !username.trim() ||
      typeof password !== 'string' ||
      !password
    ) {
      return c.json(
        { error: 'Valid database, username and password are required' },
        400
      );
    }

    const dbName = client.trim();
    const db = await getDbConnection(dbName);

    // Query usermaster mapping provided schema
    const loginSql = `
      SELECT userid, lastname, firstname, emailid, usernameid, aes_decrypt(passwd, 'passw') as pwd, accessrights, defaultlandingpage 
      FROM usermaster 
      WHERE usernameid = ?
    `;
    
    const [rows]: any = await db.execute(loginSql, [username]);

    if (rows.length === 0) {
      console.log('Failed: User not found in database');
      return c.json({ error: 'Invalid credentials' }, 401);
    }

    const user = rows[0];
    
    // Decrypting AES result (mysql2 returns a Buffer for functions like aes_decrypt)
    let decryptedPwd = '';
    if (user.pwd !== null) {
      decryptedPwd = Buffer.isBuffer(user.pwd) ? user.pwd.toString('utf8') : String(user.pwd);
    }


    // Use .trim() to ensure no trailing invisible spaces cause a mismatch
    if (decryptedPwd.trim() !== password.trim()) {
      console.log('Failed: Passwords do not match');
      return c.json({ error: 'Invalid credentials' }, 401);
    }

    console.log('Success: Passwords match!');

    // Generate a 24-character token to safely fit in the varchar(25) column
    const token = crypto.randomBytes(12).toString('hex');
    
    const updateSql = `UPDATE usermaster SET accessrights = ? WHERE userid = ?`;
    await db.execute(updateSql, [token, user.userid]);

    console.log(`-----------------------\n`);

    return c.json({
      success: true,
      message: 'Login successful',
      token: token,
      db: dbName,
      user: {
        userid: user.userid,
        usernameid: user.usernameid,
        defaultlandingpage: user.defaultlandingpage
      }
    });
  } catch (error: any) {
    console.error('Login Error:', error);
    return c.json({ error: 'Server error' }, 500);
  }
});

export default loginRoute;