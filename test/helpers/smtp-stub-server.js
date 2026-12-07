/*
 * 本机假 SMTP 服务器：只用 127.0.0.1 随机端口，解析 EHLO/AUTH/MAIL/RCPT/DATA。
 * 测试覆盖 PLAIN/LOGIN、认证失败、收件人拒绝与连接关闭；不访问外网、不落盘。
 */
import net from 'node:net';

function send(socket, code, lines = ['']) {
  const text = lines
    .map((line, index) => `${code}${index === lines.length - 1 ? ' ' : '-'}${line}`)
    .join('\r\n');
  socket.write(`${text}\r\n`);
}

function decodeToken(value) {
  try {
    return Buffer.from(String(value || ''), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function finishAuth(ctx, user, password) {
  const expected = ctx.auth;
  if (!ctx.failAuth && expected && user === expected.user && password === expected.password) {
    ctx.session.authenticated = true;
    send(ctx.socket, 235, ['2.7.0 Authentication successful']);
    return;
  }
  send(ctx.socket, 535, ['5.7.8 Authentication failed']);
}

function handleAuth(ctx, line) {
  const parts = line.split(' ');
  const mechanism = String(parts[1] || '').toUpperCase();
  if (mechanism === 'PLAIN') {
    const [, user = '', password = ''] = decodeToken(parts[2]).split('\0');
    finishAuth(ctx, user, password);
    return;
  }
  if (mechanism === 'LOGIN') {
    ctx.authStage = 'username';
    send(ctx.socket, 334, ['VXNlcm5hbWU6']);
    return;
  }
  send(ctx.socket, 504, ['5.5.4 Unsupported authentication mechanism']);
}

function handleMailCommand(ctx, line) {
  const upper = line.toUpperCase();
  if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
    send(ctx.socket, 250, ['scf-smtp', `AUTH ${ctx.mechanisms.join(' ')}`]);
    return;
  }
  if (upper.startsWith('AUTH ')) {
    handleAuth(ctx, line);
    return;
  }
  if (upper.startsWith('MAIL FROM:')) {
    ctx.session.mailFrom = line.slice(10).trim();
    send(ctx.socket, 250, ['2.1.0 Ok']);
    return;
  }
  if (upper.startsWith('RCPT TO:')) {
    const recipient = line.slice(8).trim();
    if (ctx.rejectRecipient && recipient.includes(ctx.rejectRecipient)) {
      send(ctx.socket, 550, ['5.1.1 No such user']);
    } else {
      ctx.session.recipients.push(recipient);
      send(ctx.socket, 250, ['2.1.5 Ok']);
    }
    return;
  }
  if (upper === 'DATA') {
    ctx.inData = true;
    ctx.dataLines = [];
    send(ctx.socket, 354, ['End data with <CR><LF>.<CR><LF>']);
    return;
  }
  if (upper === 'QUIT') {
    send(ctx.socket, 221, ['2.0.0 Bye']);
    ctx.socket.end();
    return;
  }
  send(ctx.socket, 502, ['5.5.2 Command not implemented']);
}

function handleAuthStage(ctx, line) {
  if (ctx.authStage === 'username') {
    ctx.authUser = decodeToken(line);
    ctx.authStage = 'password';
    send(ctx.socket, 334, ['UGFzc3dvcmQ6']);
    return true;
  }
  if (ctx.authStage === 'password') {
    ctx.authStage = '';
    finishAuth(ctx, ctx.authUser, decodeToken(line));
    return true;
  }
  return false;
}

function handleDataLine(ctx, line) {
  if (line !== '.') {
    ctx.dataLines.push(line.startsWith('..') ? line.slice(1) : line);
    return;
  }
  ctx.inData = false;
  ctx.session.mail = ctx.dataLines.join('\r\n');
  ctx.dataLines = [];
  send(ctx.socket, 250, ['2.0.0 Queued']);
}

function createSessionHandler(ctx, chunk) {
  ctx.buffer += chunk;
  let index = ctx.buffer.indexOf('\r\n');
  while (index >= 0) {
    const line = ctx.buffer.slice(0, index);
    ctx.buffer = ctx.buffer.slice(index + 2);
    if (ctx.inData) handleDataLine(ctx, line);
    else if (!handleAuthStage(ctx, line)) {
      ctx.session.commands.push(line);
      handleMailCommand(ctx, line);
    }
    index = ctx.buffer.indexOf('\r\n');
  }
}

export async function startSmtpStub(options = {}) {
  const sessions = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const session = { commands: [], recipients: [], mail: '', authenticated: false, mailFrom: '' };
    sessions.push(session);
    const ctx = {
      socket,
      session,
      auth: options.auth || null,
      failAuth: options.failAuth === true,
      mechanisms: options.mechanisms || ['PLAIN', 'LOGIN'],
      rejectRecipient: options.rejectRecipient || '',
      buffer: '',
      inData: false,
      dataLines: [],
      authStage: '',
      authUser: '',
    };
    socket.setEncoding('utf8');
    if (!options.silent) socket.write('220 scf-smtp ESMTP\r\n');
    socket.on('data', (chunk) => createSessionHandler(ctx, chunk));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    sessions,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
