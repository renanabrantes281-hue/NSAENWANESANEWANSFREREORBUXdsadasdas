require('dotenv').config();
const express = require("express");
const axios = require("axios");
const bodyParser = require("body-parser");

const PORT = process.env.PORT || 5000;
const EXPIRY_SECONDS = parseInt(process.env.EXPIRY_SECONDS) || 600;
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const CHANNEL_ID = process.env.CHANNEL_ID;

const store = new Map();

function makeKey(item) {
  if (item.jobId) return "job:" + item.jobId;
  return "msg:" + (item.id || Date.now().toString());
}

setInterval(() => {
  const now = Date.now() / 1000;
  for (let [k, v] of store.entries()) {
    if (now - (v.lastSeen || 0) > EXPIRY_SECONDS) {
      store.delete(k);
    }
  }
}, 30 * 1000);

const app = express();
app.use(bodyParser.json());

app.post("/receive", (req, res) => {
  let items = Array.isArray(req.body) ? req.body : [req.body];
  const now = Date.now() / 1000;

  items.forEach((it) => {
    const key = makeKey(it);
    if (store.has(key)) {
      const old = store.get(key);
      store.set(key, { ...old, ...it, lastSeen: now });
    } else {
      store.set(key, {
        serverName: it.serverName || "",
        moneyPerSec: it.moneyPerSec || 0,
        players: it.players || "",
        author: it.author || "",
        jobId: it.jobId || "",
        brainrots: it.brainrots || [],
        firstSeen: now,
        lastSeen: now,
        id: it.id || "",
      });
    }
  });

  res.json({ status: "ok", count: store.size });
});

app.get("/messages", (req, res) => {
  const now = Date.now() / 1000;
  let arr = [...store.values()].filter(
    (v) => now - (v.lastSeen || 0) <= EXPIRY_SECONDS
  );
  arr.sort((a, b) => b.lastSeen - a.lastSeen);
  res.json(arr);
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://127.0.0.1:${PORT}`);
  startCollector();
});

// ================== PARSER ==================
function parseEmbedFields(msg) {
  let result = {
    serverName: null,
    moneyPerSec: 0,
    players: null,
    jobId: null,
    brainrots: []
  };

  (msg.embeds || []).forEach((embed) => {
    if (!embed.description) return;

    const desc = embed.description.replace(/`/g, "").replace(/\*\*/g, "").trim();
    const lines = desc.split("\n").map(l => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // --- Server Name ---
      let serverMatch = line.match(/Top Brainrot:\s*(.+)/i);
      if (serverMatch) result.serverName = serverMatch[1];

      // --- Money Per Sec ---
      let powerMatch = line.match(/Power:\s*([\d.,]+)\s*([KMB]?)/i);
      if (powerMatch) {
        let value = parseFloat(powerMatch[1].replace(/,/g, ""));
        let suffix = (powerMatch[2] || "").toUpperCase();
        let mult = { "": 1, K: 1e3, M: 1e6, B: 1e9 }[suffix] || 1;
        result.moneyPerSec = value * mult;
      }

      // --- Server ID (JobId) ---
      if (/Server ID:/i.test(line) && lines[i + 1]) {
        let idLine = lines[i + 1].trim();
        if (/^[0-9a-fA-F-]{36}$/.test(idLine)) {
          result.jobId = idLine;
        }
      }

      // --- Brainrots ---
      let brainMatch = line.match(/•\s*(?:\[.*?\]\s*)?(.+?)\s*\((\d+)\)\s*→\s*([\d.,]+)\s*([KMB]?)/i);
      if (brainMatch) {
        let name = brainMatch[1].trim();
        let count = parseInt(brainMatch[2]);
        let value = parseFloat(brainMatch[3].replace(/,/g, ""));
        let suffix = (brainMatch[4] || "").toUpperCase();
        let mult = { "": 1, K: 1e3, M: 1e6, B: 1e9 }[suffix] || 1;
        let generation = Math.floor(value * mult);

        result.brainrots.push({ name, count, generation });
      }
    }
  });

  return result;
}


// ================== COLLECTOR ==================
async function pollNewMessages() {
  let lastId = null;
  while (true) {
    try {
      let url = `https://discord.com/api/v9/channels/${CHANNEL_ID}/messages?limit=50`;
      if (lastId) url += `&after=${lastId}`;

      let r = await axios.get(url, {
        headers: { Authorization: DISCORD_TOKEN, "User-Agent": "DiscordBot (example, v0.1)" },
      });

      if (r.status === 200 && r.data.length > 0) {
        let msgs = r.data.reverse();
        for (let m of msgs) {
          let parsed = parseEmbedFields(m);

          if (!parsed.jobId && !parsed.serverName && parsed.brainrots.length === 0) {
            lastId = m.id || lastId;
            continue;
          }

          let payload = {
            id: m.id,
            author: m.author?.username || "Unknown",
            serverName: parsed.serverName || "",
            moneyPerSec: parsed.moneyPerSec || 0,
            players: parsed.players || "",
            jobId: parsed.jobId || "",
            brainrots: parsed.brainrots || []
          };

          try {
            await axios.post(`http://127.0.0.1:${PORT}/receive`, payload, { timeout: 6000 });
            console.log("Enviado ao localhost:", payload);
          } catch (err) {
            console.error("Falha ao enviar payload:", payload);
          }
          lastId = m.id || lastId;
        }
      }
    } catch (e) {
      console.error("Erro no poll:", e.message);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function startCollector() {
  console.log("Collector rodando (polling incremental). Ctrl+C para sair.");
  pollNewMessages();
}
