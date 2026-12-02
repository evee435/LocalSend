const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const { WebSocketServer } = require('ws');
const { Bonjour } = require('bonjour-service');

const ALIAS = process.argv[2] || 'Mi PC';
const PORT = 53318;
// NUEVO: carpeta donde se guardan los archivos recibidos
const DEST_DIR = path.join(__dirname, 'recibidos');
fs.mkdirSync(DEST_DIR, { recursive: true });

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`Hola, soy ${ALIAS}`);
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  console.log(`🔗 Conexión desde ${req.socket.remoteAddress}`);
  ws.send(JSON.stringify({ type: 'hello', alias: ALIAS }));
  ws.transfer = null; // NUEVO: estado de la transferencia en curso

  // NUEVO: el segundo parámetro dice si el mensaje es binario
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      handleChunk(ws, data); // datos del archivo
      return;
    }

    // Texto: mensaje de control en JSON
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      console.log('⚠️ Mensaje inválido, lo ignoro');
      return;
    }

if (msg.type === 'offer') handleOffer(ws, msg).catch((e) => console.log(`⚠️ ${e.message}`));    else if (msg.type === 'done') handleDone(ws);
    else console.log(`📩 Mensaje desconocido: ${msg.type}`);
  });

  // NUEVO: si se cae la conexión a mitad, descartamos el archivo incompleto
  ws.on('close', () => {
    console.log('🔌 Se cerró la conexión');
    if (ws.transfer) {
      console.log('⚠️ Transferencia interrumpida, borro el archivo parcial');
      discardTransfer(ws.transfer);
      ws.transfer = null;
    }
  });
});

// Devuelve un nombre libre: foto.jpg -> foto (1).jpg -> foto (2).jpg
function uniqueName(name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = name;
  let i = 1;
  while (fs.existsSync(path.join(DEST_DIR, candidate))) {
    candidate = `${base} (${i})${ext}`;
    i++;
  }
  return candidate;
}

// Pregunta por terminal y devuelve una promesa (para poder usar await)
function ask(question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

async function handleOffer(ws, msg) {
  let name = path.basename(String(msg.name || ''));
  const size = Number(msg.size);

  if (!name || !Number.isFinite(size) || size < 0) {
    ws.send(JSON.stringify({ type: 'reject', reason: 'oferta inválida' }));
    return;
  }

  const mb = (size / 1024 / 1024).toFixed(2);
  console.log(`📦 Oferta: "${name}" (${mb} MB)`);

  const answer = await ask('¿Aceptas? (s/n): ');
  if (answer.trim().toLowerCase() !== 's') {
    ws.send(JSON.stringify({ type: 'reject', reason: 'rechazado por el usuario' }));
    console.log('❌ Rechazado');
    return;
  }

  // NUEVO: ¿ya existe un archivo con ese nombre?
  if (fs.existsSync(path.join(DEST_DIR, name))) {
    const choice = (
      await ask(`⚠️ "${name}" ya existe. [R]eemplazar, [M]antener ambos u [O]mitir: `)
    )
      .trim()
      .toLowerCase();

    if (choice === 'o') {
      ws.send(JSON.stringify({ type: 'reject', reason: 'el archivo ya existe y se omitió' }));
      console.log('⏭️ Omitido');
      return;
    }
    if (choice === 'm') {
      name = uniqueName(name);
      console.log(`📝 Se guardará como "${name}"`);
    } else {
      console.log('♻️ Se reemplazará el archivo existente');
    }
  }

  startReceiving(ws, name, size);
  ws.send(JSON.stringify({ type: 'accept' }));
  console.log('✅ Aceptado, esperando datos...');
}

// NUEVO: abre un stream de escritura y guarda el estado
function startReceiving(ws, name, size) {
  const filePath = path.join(DEST_DIR, name);
  const stream = fs.createWriteStream(filePath);
  stream.on('error', (err) => console.log(`⚠️ Error de disco: ${err.message}`));
  ws.transfer = { name, filePath, stream, expected: size, received: 0 };
}

// NUEVO: llega un trozo binario
function handleChunk(ws, chunk) {
  const t = ws.transfer;
  if (!t) return; // datos sin haber aceptado: se ignoran

  t.received += chunk.length;
  if (t.received > t.expected) {
    console.log('⚠️ Llegaron más bytes de los ofrecidos, aborto');
    discardTransfer(t);
    ws.transfer = null;
    ws.send(JSON.stringify({ type: 'complete', ok: false, reason: 'excede el tamaño' }));
    return;
  }

  const canContinue = t.stream.write(chunk);
  if (!canContinue && typeof ws.pause === 'function') {
    // Backpressure: el disco no da abasto, pausamos la recepción
    ws.pause();
    t.stream.once('drain', () => ws.resume());
  }
}

// NUEVO: el cliente avisa que terminó
function handleDone(ws) {
  const t = ws.transfer;
  if (!t) return;
  ws.transfer = null;

  t.stream.end(() => {
    const ok = t.received === t.expected;
    console.log(
      ok
        ? `✅ Guardado: ${t.filePath} (${t.received} bytes)`
        : `❌ Tamaño distinto: esperaba ${t.expected}, llegaron ${t.received}`
    );
    if (!ok) fs.unlink(t.filePath, () => {});
    ws.send(JSON.stringify({ type: 'complete', ok, received: t.received }));
  });
}

// NUEVO: cierra el stream y borra el archivo parcial
function discardTransfer(t) {
  t.stream.destroy();
  t.stream.once('close', () => fs.unlink(t.filePath, () => {}));
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚪 Servidor escuchando en el puerto ${PORT}`);
  console.log(`📁 Los archivos se guardan en ${DEST_DIR}`);

  const bonjour = new Bonjour();
  bonjour.publish({
    name: ALIAS,
    type: 'minisend',
    port: PORT,
    txt: { deviceType: 'desktop' },
  });
  console.log(`📡 Anunciando "${ALIAS}"`);

  process.on('SIGINT', () => {
    bonjour.unpublishAll(() => {
      bonjour.destroy();
      process.exit(0);
    });
  });
});