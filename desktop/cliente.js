const fs = require('node:fs');
const path = require('node:path');
const { Bonjour } = require('bonjour-service');
const WebSocket = require('ws');

const CHUNK_SIZE = 64 * 1024; // 64 KB por trozo

const filePath = process.argv[2];
if (!filePath || !fs.existsSync(filePath)) {
  console.log('Uso: bun run cliente.js <ruta-del-archivo>');
  process.exit(1);
}

const stats = fs.statSync(filePath);
const name = path.basename(filePath);

const bonjour = new Bonjour();
const browser = bonjour.find({ type: 'minisend' });

console.log('🔍 Buscando dispositivos...');

function finish() {
  browser.stop();
  bonjour.destroy();
}

// NUEVO: muestra porcentaje, velocidad y tiempo estimado en una sola línea
function printProgress(sent, total, startTime) {
  const seconds = (Date.now() - startTime) / 1000 || 0.001;
  const speed = sent / 1024 / 1024 / seconds; // MB/s
  const pct = total === 0 ? 100 : (sent / total) * 100;
  const remaining = speed > 0 ? (total - sent) / 1024 / 1024 / speed : 0;
  process.stdout.write(
    `\r📤 ${pct.toFixed(1)}%  ${speed.toFixed(1)} MB/s  faltan ~${remaining.toFixed(0)} s   `
  );
}

// NUEVO: lee el archivo por partes y lo manda como mensajes binarios
async function sendFile(ws) {
  const stream = fs.createReadStream(filePath, { highWaterMark: CHUNK_SIZE });
  const startTime = Date.now();
  let sent = 0;
  let lastPrint = 0;

  for await (const chunk of stream) {
    // Backpressure: esperamos a que este trozo salga antes de leer el siguiente
    await new Promise((resolve, reject) =>
      ws.send(chunk, (err) => (err ? reject(err) : resolve()))
    );
    sent += chunk.length;

    if (Date.now() - lastPrint > 250) {
      printProgress(sent, stats.size, startTime);
      lastPrint = Date.now();
    }
  }

  printProgress(sent, stats.size, startTime);
  console.log('\n📨 Envío terminado, esperando confirmación...');
  ws.send(JSON.stringify({ type: 'done' }));
}

browser.once('up', (s) => {
  const ip = s.addresses.find((a) => !a.includes(':'));
  console.log(`✅ Encontré "${s.name}" en ${ip}:${s.port}`);

  const ws = new WebSocket(`ws://${ip}:${s.port}`);
  let completed = false;

  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());

    if (msg.type === 'hello') {
      console.log(`👋 Saludo de ${msg.alias}. Ofrezco "${name}"...`);
      ws.send(JSON.stringify({ type: 'offer', name, size: stats.size }));
    } else if (msg.type === 'accept') {
      console.log('✅ Aceptaron, enviando...');
      sendFile(ws).catch((err) => {
        console.log(`\n⚠️ Falló el envío: ${err.message}`);
        ws.close();
        finish();
      });
    } else if (msg.type === 'reject') {
      console.log(`❌ Rechazaron${msg.reason ? `: ${msg.reason}` : ''}`);
      ws.close();
      finish();
    } else if (msg.type === 'complete') {
      completed = true;
      console.log(
        msg.ok
          ? `🎉 Transferencia correcta (${msg.received} bytes recibidos)`
          : `❌ El servidor reportó error: ${msg.reason || 'tamaño distinto'}`
      );
      ws.close();
      finish();
    }
  });

  ws.on('close', () => {
    if (!completed) console.log('\n🔌 Conexión perdida antes de terminar');
    finish();
  });

  ws.on('error', (err) => {
    console.log(`⚠️ Error de conexión: ${err.message}`);
    finish();
  });
});