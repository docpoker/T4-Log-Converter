(() => {
  const POSITIONS = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
  const SEAT_NO = { UTG: 1, HJ: 2, CO: 3, BTN: 4, SB: 5, BB: 6 };
  const POSITION_TAG = {
    UTG: "",
    HJ: "",
    CO: "",
    BTN: " (button)",
    SB: " (small blind)",
    BB: " (big blind)",
  };
  const HERO_STORAGE_KEY = "t4ps.heroName";
  const STOP_ON_FIRST_ERROR = true;

  const suitMap = {
    "♠": "s",
    "♥": "h",
    "♦": "d",
    "♣": "c",
    s: "s",
    h: "h",
    d: "d",
    c: "c",
    S: "s",
    H: "h",
    D: "d",
    C: "c",
  };

  const inputEl = document.getElementById("inputText");
  const outputEl = document.getElementById("outputText");
  const statsEl = document.getElementById("statsText");
  const heroSelectEl = document.getElementById("heroSelect");
  const errorPanelEl = document.getElementById("errorPanel");
  const errorTextEl = document.getElementById("errorText");
  const convertBtn = document.getElementById("convertBtn");
  const copyBtn = document.getElementById("copyBtn");
  const downloadBtn = document.getElementById("downloadBtn");
  let copyFeedbackTimer = null;

  function sanitizeName(name) {
    if (!name) return "";
    return name
      .replace(/\*/g, "x")
      .replace(/\s+/g, "_")
      .replace(/[^A-Za-z0-9_-]/g, "");
  }

  function sanitizeHandId(rawId, fallback) {
    const cleaned = (rawId || "").replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
    return cleaned || fallback;
  }

  function parseCard(raw) {
    const t = (raw || "").trim();
    if (!t || t === "-") return "";
    const rank = t[0] ? t[0].toUpperCase() : "";
    const suitRaw = t.slice(1).trim();
    const suit = suitMap[suitRaw] || suitMap[t[t.length - 1]];
    if (!rank || !suit || !/^[AKQJT2-9]$/.test(rank)) return "";
    return `${rank}${suit}`;
  }

  function parseAmountBb(text) {
    if (!text) return null;
    const m = text.match(/([0-9]+(?:\.[0-9]+)?)\s*bb/i);
    return m ? Number(m[1]) : null;
  }

  function minuteIdFromDateTime(date, time) {
    return `${date.replace(/\//g, "")}${time.replace(":", "")}`;
  }

  function buildNumericHandIds(hands) {
    const minuteCounts = {};
    const minuteUsed = {};
    const ids = [];

    for (const hand of hands) {
      const base = minuteIdFromDateTime(hand.date, hand.time);
      minuteCounts[base] = (minuteCounts[base] || 0) + 1;
    }

    for (const hand of hands) {
      const base = minuteIdFromDateTime(hand.date, hand.time);
      if (minuteCounts[base] === 1) {
        ids.push(base);
        continue;
      }
      const index = minuteUsed[base] || 0;
      minuteUsed[base] = index + 1;
      ids.push(`${base}${String(index).padStart(2, "0")}`);
    }

    return ids;
  }

  function splitHandBlocks(rawText) {
    const text = (rawText || "").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const starts = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (/^\s*Hand\s+#/i.test(lines[i])) starts.push(i);
    }
    const blocks = [];
    for (let i = 0; i < starts.length; i += 1) {
      const start = starts[i];
      const end = i + 1 < starts.length ? starts[i + 1] : lines.length;
      blocks.push({ startLine: start + 1, lines: lines.slice(start, end) });
    }
    return blocks;
  }

  function createError(handId, lineNo, message) {
    const idLabel = handId || "(unknown hand)";
    return `Hand ${idLabel}, line ${lineNo}: ${message}`;
  }

  function parseActionLine(text, hand, lineNo) {
    const trimmed = text.trim();
    let position = null;
    for (const p of POSITIONS) {
      if (trimmed.startsWith(p)) {
        position = p;
        break;
      }
    }
    if (!position) {
      throw new Error(createError(hand.rawHandId, lineNo, `action line format error: ${trimmed}`));
    }

    const rest = trimmed.slice(position.length).trim();
    const m = rest.match(/^(.+?)\s+(Fold|Check|Call|Bet|Raise)\s*(.*)$/i);
    if (!m) {
      throw new Error(createError(hand.rawHandId, lineNo, `unsupported action line: ${trimmed}`));
    }

    const action = m[2].toLowerCase();
    const extra = m[3] || "";
    const amountBb = parseAmountBb(extra);
    const allIn = /all-?in/i.test(extra);

    if ((action === "call" || action === "bet" || action === "raise") && amountBb == null) {
      throw new Error(createError(hand.rawHandId, lineNo, `amount not found in action line: ${trimmed}`));
    }

    return { position, action, amountBb, allIn, source: trimmed };
  }

  function parseHandBlock(block, index) {
    const lines = block.lines;
    if (!lines.length) {
      throw new Error(createError("(none)", block.startLine, "empty hand block"));
    }

    const handLine = lines[0].trim();
    const handIdMatch = handLine.match(/^Hand\s+#(.+)$/i);
    if (!handIdMatch) {
      throw new Error(createError("(none)", block.startLine, `invalid hand header: ${handLine}`));
    }
    const rawHandId = handIdMatch[1].trim();

    let metaIndex = -1;
    let date = "";
    let time = "";
    let sec = "00";
    let sb = 0;
    let bb = 0;
    for (let i = 1; i < lines.length; i += 1) {
      const t = lines[i].trim();
      const m = t.match(/^(\d{4}\/\d{2}\/\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*·\s*6-Max\s+NLH\s*\(([0-9.]+)\/([0-9.]+)\)$/i);
      if (m) {
        metaIndex = i;
        date = m[1];
        time = m[2];
        sec = m[3] || "00";
        sb = Number(m[4]);
        bb = Number(m[5]);
        break;
      }
    }
    if (metaIndex < 0) {
      throw new Error(createError(rawHandId, block.startLine, "date/blind line not found"));
    }

    const sections = { Preflop: -1, Flop: -1, Turn: -1, River: -1, Result: -1 };
    for (let i = 0; i < lines.length; i += 1) {
      const key = lines[i].trim();
      if (Object.prototype.hasOwnProperty.call(sections, key)) sections[key] = i;
    }
    if (sections.Preflop < 0 || sections.Result < 0) {
      throw new Error(createError(rawHandId, block.startLine, "required section missing (Preflop/Result)"));
    }

    const seatData = {};
    let cursor = metaIndex + 1;
    while (cursor < lines.length) {
      const t = lines[cursor].trim();
      if (!t) {
        cursor += 1;
        continue;
      }
      if (sections[t] >= 0 || t === "Preflop" || t === "Flop" || t === "Turn" || t === "River" || t === "Result") {
        break;
      }
      if (!POSITIONS.includes(t)) {
        cursor += 1;
        continue;
      }
      const pos = t;
      const name = (lines[cursor + 1] || "").trim();
      const stackLine = (lines[cursor + 2] || "").trim();
      const card1 = parseCard((lines[cursor + 3] || "").trim());
      const card2 = parseCard((lines[cursor + 4] || "").trim());
      const stackMatch = stackLine.match(/^\(([0-9]+(?:\.[0-9]+)?)bb\)$/i);
      if (!name || !stackMatch) {
        throw new Error(createError(rawHandId, block.startLine + cursor, `invalid player block at ${pos}`));
      }
      seatData[pos] = {
        pos,
        rawName: name,
        name: sanitizeName(name),
        stackBb: Number(stackMatch[1]),
        holeCards: card1 && card2 ? [card1, card2] : [],
      };
      cursor += 6;
    }

    for (const p of POSITIONS) {
      if (!seatData[p]) {
        throw new Error(createError(rawHandId, block.startLine, `seat data missing for ${p}`));
      }
    }

    const dupCount = {};
    for (const p of POSITIONS) {
      const n = seatData[p].name || p;
      dupCount[n] = (dupCount[n] || 0) + 1;
    }
    const suffixCount = {};
    for (const p of POSITIONS) {
      let n = seatData[p].name || p;
      if (dupCount[n] > 1) {
        suffixCount[n] = (suffixCount[n] || 0) + 1;
        n = `${n}_${suffixCount[n]}`;
      }
      seatData[p].name = n;
    }

    const floor = sections.Flop > -1 ? sections.Flop : sections.Result;
    const turn = sections.Turn > -1 ? sections.Turn : sections.Result;
    const river = sections.River > -1 ? sections.River : sections.Result;

    const actionLines = {
      preflop: lines.slice(sections.Preflop + 1, floor),
      flop: sections.Flop > -1 ? lines.slice(sections.Flop + 1, turn) : [],
      turn: sections.Turn > -1 ? lines.slice(sections.Turn + 1, river) : [],
      river: sections.River > -1 ? lines.slice(sections.River + 1, sections.Result) : [],
      result: lines.slice(sections.Result + 1),
    };

    function parseStreetActions(rawLines, startLineNo) {
      const cards = [];
      const actions = [];
      for (let i = 0; i < rawLines.length; i += 1) {
        const t = rawLines[i].trim();
        if (!t || t === "-") continue;
        const card = parseCard(t);
        if (card) {
          cards.push(card);
          continue;
        }
        actions.push(parseActionLine(t, { rawHandId }, startLineNo + i));
      }
      return { cards, actions };
    }

    const preflopActions = [];
    for (let i = 0; i < actionLines.preflop.length; i += 1) {
      const t = actionLines.preflop[i].trim();
      if (!t || t === "-") continue;
      preflopActions.push(parseActionLine(t, { rawHandId }, block.startLine + sections.Preflop + 1 + i));
    }

    const flopStreet = parseStreetActions(actionLines.flop, block.startLine + (sections.Flop > -1 ? sections.Flop + 1 : sections.Result));
    const turnStreet = parseStreetActions(actionLines.turn, block.startLine + (sections.Turn > -1 ? sections.Turn + 1 : sections.Result));
    const riverStreet = parseStreetActions(actionLines.river, block.startLine + (sections.River > -1 ? sections.River + 1 : sections.Result));

    const winners = [];
    let rakeBb = 0;
    for (let i = 0; i < actionLines.result.length; i += 1) {
      const t = actionLines.result[i].trim();
      if (!t) continue;
      const w = t.match(/^(.+?)\s+wins\s+([0-9]+(?:\.[0-9]+)?)bb$/i);
      if (w) {
        winners.push({ rawName: w[1].trim(), amountBb: Number(w[2]) });
        continue;
      }
      const r = t.match(/^Rake:\s*([0-9]+(?:\.[0-9]+)?)bb$/i);
      if (r) {
        rakeBb = Number(r[1]);
      }
    }
    if (!winners.length) {
      throw new Error(createError(rawHandId, block.startLine + sections.Result, "winner line not found"));
    }

    return {
      index,
      rawHandId,
      date,
      time,
      second: sec,
      sb,
      bb,
      seatData,
      preflopActions,
      flopStreet,
      turnStreet,
      riverStreet,
      winners,
      rakeBb,
    };
  }

  function fmtBb(value) {
    if (value == null || !Number.isFinite(value)) return "不明";
    const rounded = Math.round(value * 100) / 100;
    return String(rounded).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
  }

  function fmtPot(value) {
    return value == null || !Number.isFinite(value) ? "不明" : `${fmtBb(value)}bb`;
  }

  function parseStatsText(text) {
    const lines = (text || "").replace(/\r\n?/g, "\n").split("\n");
    const knownKeys = new Set(["総ハンド数", "実収支", "Win Rate", "収支 (EV)", "Win Rate (EV)", "VPIP", "PFR", "3Bet"]);
    const entries = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line) {
        i += 1;
        continue;
      }

      const nameMatch = line.match(/^(.+?)\s*\(.*\)\s*$/);
      const playerName = (nameMatch ? nameMatch[1] : line).trim();
      i += 1;

      const stats = {};
      while (i < lines.length) {
        const k = lines[i].trim();
        if (!k) {
          i += 1;
          break;
        }
        const kv = k.match(/^(.+?)\s*:\s*(.*)$/);
        if (kv && knownKeys.has(kv[1].trim())) {
          stats[kv[1].trim()] = kv[2].trim();
          i += 1;
          continue;
        }
        if (knownKeys.has(k)) {
          stats[k] = (lines[i + 1] || "").trim();
          i += 2;
          continue;
        }
        const nextHeader = k.match(/^(.+?)\s*\(.*\)\s*$/);
        if (nextHeader && !knownKeys.has(k)) break;
        i += 1;
      }

      entries.push({ playerName, stats });
    }

    return entries;
  }

  function getTargetPositions(hand) {
    const targets = [];
    const seen = new Set();
    for (const a of hand.preflopActions) {
      if ((a.action === "raise" || a.action === "call") && !seen.has(a.position)) {
        seen.add(a.position);
        targets.push(a.position);
      }
    }
    for (const a of hand.flopStreet.actions) {
      if (a.position === "BB" && a.action === "check" && !seen.has("BB")) {
        seen.add("BB");
        targets.push("BB");
      }
    }
    return targets.filter((p) => hand.seatData[p] && hand.seatData[p].holeCards.length === 2);
  }

  function convertStreetActions(hand, actions, targets, streetState, investedTotal, streetStartRemaining) {
    const filteredLines = [];
    const indexByPos = {};
    const appendToken = (pos, token) => {
      if (!targets.has(pos)) return;
      if (indexByPos[pos] == null) {
        indexByPos[pos] = filteredLines.length;
        filteredLines.push({ pos, tokens: [token] });
      } else {
        filteredLines[indexByPos[pos]].tokens.push(token);
      }
    };

    for (const action of actions) {
      const pos = action.position;
      let addBb = 0;
      let token = "";

      if (action.action === "check") {
        token = "x";
      } else if (action.action === "fold") {
        token = "f";
      } else if (action.action === "call") {
        const toBb = action.amountBb;
        addBb = toBb - streetState.paid[pos];
        if (addBb < -1e-9) {
          return { lines: [], ok: false };
        }
        addBb = Math.max(addBb, 0);
        streetState.paid[pos] += addBb;
        streetState.streetMax = Math.max(streetState.streetMax, streetState.paid[pos]);
        token = "c";
      } else if (action.action === "bet") {
        addBb = action.amountBb;
        streetState.paid[pos] += addBb;
        streetState.streetMax = Math.max(streetState.streetMax, streetState.paid[pos]);
        const jam = Math.abs(action.amountBb - streetStartRemaining[pos]) <= 0.05;
        token = jam ? "jam" : `b${fmtBb(action.amountBb)}bb`;
      } else if (action.action === "raise") {
        const toBb = action.amountBb;
        addBb = toBb - streetState.paid[pos];
        if (addBb <= 0) {
          return { lines: [], ok: false };
        }
        streetState.paid[pos] = toBb;
        streetState.streetMax = Math.max(streetState.streetMax, toBb);
        const jam = Math.abs(action.amountBb - streetStartRemaining[pos]) <= 0.05;
        token = jam ? "jam" : `r${fmtBb(action.amountBb)}bb`;
      }

      investedTotal[pos] += addBb;
      appendToken(pos, token);
    }

    return {
      ok: true,
      lines: filteredLines.map((x) => `${x.pos} ${x.tokens.join("/")}`),
    };
  }

  function buildOutputHand(hand, heroName, statsEntries) {
    const heroPos = POSITIONS.find((p) => hand.seatData[p].name === heroName) || "";
    const targets = getTargetPositions(hand);
    const targetSet = new Set(targets);
    const warnings = [];

    const effBb = targets.length ? Math.min(...targets.map((p) => hand.seatData[p].stackBb)) : null;
    const sbInBb = hand.sb / hand.bb;
    const investedTotal = { UTG: 0, HJ: 0, CO: 0, BTN: 0, SB: sbInBb, BB: 1 };
    const potByStreet = { flop: null, turn: null, river: null };

    const preState = {
      paid: { UTG: 0, HJ: 0, CO: 0, BTN: 0, SB: sbInBb, BB: 1 },
      streetMax: 1,
    };
    const preRemain = {};
    for (const p of POSITIONS) preRemain[p] = hand.seatData[p].stackBb - investedTotal[p];
    const pre = convertStreetActions(hand, hand.preflopActions, targetSet, preState, investedTotal, preRemain);
    if (!pre.ok) throw new Error(`preflop action parse failed: ${hand.rawHandId}`);

    potByStreet.flop = POSITIONS.reduce((acc, p) => acc + investedTotal[p], 0);
    const flopState = { paid: { UTG: 0, HJ: 0, CO: 0, BTN: 0, SB: 0, BB: 0 }, streetMax: 0 };
    const flopRemain = {};
    for (const p of POSITIONS) flopRemain[p] = hand.seatData[p].stackBb - investedTotal[p];
    const flop = convertStreetActions(hand, hand.flopStreet.actions, targetSet, flopState, investedTotal, flopRemain);
    if (!flop.ok) throw new Error(`flop action parse failed: ${hand.rawHandId}`);

    potByStreet.turn = POSITIONS.reduce((acc, p) => acc + investedTotal[p], 0);
    const turnState = { paid: { UTG: 0, HJ: 0, CO: 0, BTN: 0, SB: 0, BB: 0 }, streetMax: 0 };
    const turnRemain = {};
    for (const p of POSITIONS) turnRemain[p] = hand.seatData[p].stackBb - investedTotal[p];
    const turn = convertStreetActions(hand, hand.turnStreet.actions, targetSet, turnState, investedTotal, turnRemain);
    if (!turn.ok) throw new Error(`turn action parse failed: ${hand.rawHandId}`);

    potByStreet.river = POSITIONS.reduce((acc, p) => acc + investedTotal[p], 0);
    const riverState = { paid: { UTG: 0, HJ: 0, CO: 0, BTN: 0, SB: 0, BB: 0 }, streetMax: 0 };
    const riverRemain = {};
    for (const p of POSITIONS) riverRemain[p] = hand.seatData[p].stackBb - investedTotal[p];
    const river = convertStreetActions(hand, hand.riverStreet.actions, targetSet, riverState, investedTotal, riverRemain);
    if (!river.ok) throw new Error(`river action parse failed: ${hand.rawHandId}`);

    const boardFlop = hand.flopStreet.cards.slice(0, 3).join(" ");
    const boardTurn = [...hand.flopStreet.cards.slice(0, 3), ...hand.turnStreet.cards.slice(0, 1)].join(" ");
    const boardRiver = [...hand.flopStreet.cards.slice(0, 3), ...hand.turnStreet.cards.slice(0, 1), ...hand.riverStreet.cards.slice(0, 1)].join(" ");
    const hasTurn = hand.turnStreet.cards.length > 0 || hand.turnStreet.actions.length > 0;
    const hasRiver = hand.riverStreet.cards.length > 0 || hand.riverStreet.actions.length > 0;

    const mappedStats = [];
    for (const entry of statsEntries) {
      let mappedPos = null;
      for (const p of POSITIONS) {
        const seat = hand.seatData[p];
        if (
          entry.playerName === seat.rawName ||
          sanitizeName(entry.playerName) === seat.name ||
          sanitizeName(entry.playerName) === sanitizeName(seat.rawName)
        ) {
          mappedPos = p;
          break;
        }
      }
      if (!mappedPos) {
        warnings.push(`Hand ${hand.rawHandId}: スタッツのプレイヤー「${entry.playerName}」はこのハンドにいません。`);
        continue;
      }
      if (!targetSet.has(mappedPos)) {
        warnings.push(`Hand ${hand.rawHandId}: スタッツのプレイヤー「${entry.playerName}」(${mappedPos})は記録対象アクションがありません。`);
      }
      mappedStats.push({ pos: mappedPos, stats: entry.stats });
    }

    const out = [];
    out.push("# 📍 ゲーム環境");
    out.push("- 環境：Ten-Four");
    out.push("- ゲーム形式：Cash");
    out.push(`- ブラインド：${fmtBb(hand.sb)}/${fmtBb(hand.bb)}`);
    out.push("");
    out.push("# 📝 アクション");
    out.push("## Hands and Stacks");
    out.push(`eff. ${fmtBb(effBb)}bb`);
    for (const p of targets) {
      const heroTag = p === heroPos ? "(Hero)" : "";
      out.push(`${p}${heroTag}: ${hand.seatData[p].holeCards.join("")}`);
    }
    out.push("");
    out.push("## Preflop");
    for (const l of pre.lines) out.push(l);
    out.push("");
    out.push(`## Flop ${boardFlop} (${fmtPot(potByStreet.flop)})`);
    for (const l of flop.lines) out.push(l);
    if (hasTurn) {
      out.push("");
      out.push(`## Turn ${boardTurn} (${fmtPot(potByStreet.turn)})`);
      for (const l of turn.lines) out.push(l);
    }
    if (hasRiver) {
      out.push("");
      out.push(`## River ${boardRiver} (${fmtPot(potByStreet.river)})`);
      for (const l of river.lines) out.push(l);
    }
    out.push("");
    out.push("# 🧑‍💼 プレイヤー情報");
    for (let i = 0; i < mappedStats.length; i += 1) {
      const entry = mappedStats[i];
      const s = entry.stats;
      out.push(`[${entry.pos}]`);
      out.push(`総ハンド数:${s["総ハンド数"] || ""}　実収支:${s["実収支"] || ""}　Win Rate:${s["Win Rate"] || ""}`);
      out.push(`収支 (EV):${s["収支 (EV)"] || ""}　Win Rate (EV):${s["Win Rate (EV)"] || ""}`);
      out.push(`VPIP:${s.VPIP || ""}　PFR:${s.PFR || ""}　3Bet:${s["3Bet"] || ""}`);
      if (i + 1 < mappedStats.length) out.push("");
    }
    out.push("");
    out.push("# 🧠 プレイ時に考えていたこと");
    out.push("# 👀 振り返り");
    out.push("# 💡 学び");

    return {
      text: out.join("\n"),
      warnings,
    };
  }

  function extractPreviewAndNames(text) {
    const blocks = splitHandBlocks(text);
    const names = [];
    const preview = [];

    for (const block of blocks) {
      const line0 = (block.lines[0] || "").trim();
      const idMatch = line0.match(/^Hand\s+#(.+)$/i);
      const rawId = idMatch ? idMatch[1].trim() : "(unknown)";

      let dt = "(time unknown)";
      for (let i = 1; i < block.lines.length; i += 1) {
        const t = block.lines[i].trim();
        const m = t.match(/^(\d{4}\/\d{2}\/\d{2})\s+(\d{2}:\d{2})(?::\d{2})?/);
        if (m) {
          dt = `${m[1]} ${m[2]}`;
          break;
        }
      }

      preview.push({ handId: sanitizeHandId(rawId, rawId), dateTime: dt });

      for (let i = 0; i < block.lines.length; i += 1) {
        const t = block.lines[i].trim();
        if (POSITIONS.includes(t) && i + 1 < block.lines.length) {
          const nm = sanitizeName(block.lines[i + 1].trim());
          if (nm) names.push({ pos: t, name: nm });
        }
      }
    }

    return { preview, names };
  }

  function refreshPreviewAndHeroCandidates() {
    const { names } = extractPreviewAndNames(inputEl.value);

    const order = { UTG: 1, HJ: 2, CO: 3, BTN: 4, SB: 5, BB: 6 };
    const unique = [];
    const seen = new Set();
    names.sort((a, b) => order[a.pos] - order[b.pos]);
    for (const x of names) {
      if (!seen.has(x.name)) {
        seen.add(x.name);
        unique.push(x.name);
      }
    }

    const storedHero = localStorage.getItem(HERO_STORAGE_KEY) || "";
    heroSelectEl.innerHTML = "";

    if (!unique.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "(候補なし)";
      heroSelectEl.appendChild(option);
      return;
    }

    for (const name of unique) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      heroSelectEl.appendChild(option);
    }

    let selected = "";
    if (storedHero && unique.includes(storedHero)) {
      selected = storedHero;
    } else {
      const bbName = names.find((x) => x.pos === "BB");
      selected = bbName ? bbName.name : unique[0];
    }
    heroSelectEl.value = selected;
    localStorage.setItem(HERO_STORAGE_KEY, selected);
  }

  function setError(message) {
    if (!message) {
      errorPanelEl.hidden = true;
      errorTextEl.textContent = "";
      return;
    }
    errorPanelEl.hidden = false;
    errorTextEl.textContent = message;
  }

  function convertAll() {
    setError("");
    outputEl.value = "";

    const text = inputEl.value.trim();
    if (!text) {
      setError("入力が空です。");
      return;
    }

    const blocks = splitHandBlocks(text);
    if (!blocks.length) {
      setError("Hand # で始まるブロックが見つかりません。");
      return;
    }

    const hero = heroSelectEl.value || "";
    if (hero) localStorage.setItem(HERO_STORAGE_KEY, hero);
    const statsEntries = parseStatsText(statsEl ? statsEl.value : "");

    const parsedHands = [];
    const errors = [];
    for (let i = 0; i < blocks.length; i += 1) {
      try {
        parsedHands.push(parseHandBlock(blocks[i], i));
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        if (STOP_ON_FIRST_ERROR) break;
      }
    }

    if (errors.length) {
      setError(errors.join("\n"));
      return;
    }

    const outHands = [];
    const warnings = [];
    for (let i = 0; i < parsedHands.length; i += 1) {
      const hand = parsedHands[i];
      try {
        const built = buildOutputHand(hand, hero, statsEntries);
        outHands.push(built.text);
        for (const w of built.warnings) warnings.push(w);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    outputEl.value = outHands.join("\n\n");
    if (warnings.length) {
      const uniq = [...new Set(warnings)];
      setError(`注意:\n${uniq.join("\n")}`);
    }
  }

  async function copyOutput() {
    if (!outputEl.value) return;
    try {
      await navigator.clipboard.writeText(outputEl.value);
      if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
      copyBtn.classList.add("copy-success");
      copyBtn.textContent = "✓ Copy";
      copyFeedbackTimer = setTimeout(() => {
        copyBtn.classList.remove("copy-success");
        copyBtn.textContent = "Copy";
        copyFeedbackTimer = null;
      }, 1200);
    } catch (_err) {
      setError("クリップボードへのコピーに失敗しました。ブラウザ権限を確認してください。");
    }
  }

  function downloadOutput() {
    if (!outputEl.value) return;
    const blob = new Blob([outputEl.value], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "t4_study_note.md";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  convertBtn.addEventListener("click", convertAll);
  copyBtn.addEventListener("click", copyOutput);
  downloadBtn.addEventListener("click", downloadOutput);

  inputEl.addEventListener("input", () => {
    outputEl.value = "";
    setError("");
    refreshPreviewAndHeroCandidates();
  });
  heroSelectEl.addEventListener("change", () => {
    localStorage.setItem(HERO_STORAGE_KEY, heroSelectEl.value || "");
  });

  refreshPreviewAndHeroCandidates();
})();
