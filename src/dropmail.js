'use strict';

const ENDPOINT = 'https://dropmail.me/api/graphql';

function normalizeToken(value) {
  let token = String(value || '').trim();
  const embedded = token.match(/^https:\/\/dropmail\.me\/api\/graphql\/(.+?)\/?$/i);
  if (embedded) token = embedded[1].trim();
  return token.replace(/^\/+|\/+$/g, '');
}

function scrub(value, secret) {
  const text = String(value || '');
  return secret ? text.split(secret).join('[redacted]') : text;
}

function randomPart(length = 8) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => collectStrings(item, out));
  return out;
}

function htmlToVisibleText(value) {
  return String(value || '')
    .replace(/<style[\\s\\S]*?<\\/style>/gi, ' ')
    .replace(/<script[\\s\\S]*?<\\/script>/gi, ' ')
    .replace(/<head[\\s\\S]*?<\\/head>/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim();
}
function messageText(message) {
  return htmlToVisibleText([message.text || '', message.html || ''].join(' '));
}

function messageDate(message) {
  return message.receivedAt || message.received_at || message.date || message.timestamp || message.internalDate || '';
}

function messageId(message) {
  return String(message.id || message.messageId || message.message_id || message.uid || '');
}

function addressOf(address) {
  return typeof address === 'string' ? address : address && (address.address || address.email || '');
}

class DropMailClient {
  constructor(token, { endpoint = ENDPOINT } = {}) {
    this.token = normalizeToken(token);
    const base = String(endpoint || ENDPOINT).trim().replace(/\/+$/, '');
    this.endpoint = `${base}/${encodeURIComponent(this.token)}`;
    if (!this.token) throw new Error('DROPMAIL_TOKEN is required');
  }

  async graphql(query, variables = {}) {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      redirect: 'follow',
    });
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch {}
    if (!response.ok) {
      const summary = scrub(text.replace(/\s+/g, ' ').trim().slice(0, 300), this.token) || 'empty response body';
      throw new Error(`DropMail GraphQL HTTP ${response.status}: ${summary}`);
    }
    if (!payload || !payload.data) {
      const errors = payload && payload.errors;
      const detail = Array.isArray(errors) ? errors.map((item) => item.message).join('; ') : 'invalid response';
      throw new Error('DropMail GraphQL: ' + scrub(detail.slice(0, 220), this.token));
    }
    if (Array.isArray(payload.errors) && payload.errors.length) {
      throw new Error('DropMail GraphQL: ' + scrub(payload.errors.map((item) => item.message).join('; ').slice(0, 220), this.token));
    }
    return payload.data;
  }

  async introduceSession() {
    const data = await this.graphql(
      'mutation IntroduceSession { introduceSession { id expiresAt addresses { address } } }'
    );
    const session = data.introduceSession || {};
    const address = addressOf((session.addresses || [])[0]);
    if (!session.id || !address) throw new Error('DropMail introduceSession returned no id/address');
    return { id: String(session.id), address, addresses: [address], expiresAt: session.expiresAt || null };
  }

  async introduceAddress(sessionId, address) {
    const variants = [
      {
        query: 'mutation IntroduceAddress($id: ID!, $address: String!) { introduceAddress(sessionId: $id, address: $address) { address } }',
        variables: { id: sessionId, address },
      },
      {
        query: 'mutation IntroduceAddress($id: ID!, $address: String!) { introduceAddress(input: { sessionId: $id, address: $address }) { address } }',
        variables: { id: sessionId, address },
      },
    ];
    let lastError = null;
    for (const variant of variants) {
      try {
        const data = await this.graphql(variant.query, variant.variables);
        const result = data.introduceAddress || data.introduceSession || {};
        const created = addressOf(result) || addressOf((result.addresses || [])[0]) || address;
        if (created) return created;
      } catch (error) {
        lastError = error;
        if (!/unknown argument|cannot query field|doesn't exist|field .* not found/i.test(error.message)) break;
      }
    }
    throw lastError || new Error('DropMail introduceAddress failed');
  }

  async extendedAddress(session, { prefix = 'mail', separator } = {}) {
    const base = String(session.address || '');
    const at = base.lastIndexOf('@');
    if (at < 1) throw new Error('DropMail session address is invalid');
    const local = base.slice(0, at).replace(/[^a-z0-9._-]/gi, '').slice(0, 32) || prefix;
    const domain = base.slice(at + 1);
    const joiner = separator || ['.', '-', '+'][Math.floor(Math.random() * 3)];
    const candidate = local + joiner + prefix.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) + randomPart(8) + '@' + domain;
    session.addresses = Array.from(new Set([...(session.addresses || []), candidate]));
    return candidate;
  }

  async getMessages(sessionId) {
    const data = await this.graphql(
      'query SessionMessages($id: ID!) { session(id: $id) { id addresses { address } mails { id rawSize fromAddr toAddr headerSubject text html } } }',
      { id: sessionId }
    );
    const session = data.session;
    return session && Array.isArray(session.mails) ? session.mails : [];
  }

  async poll(sessionId, { timeoutMs = 180000, startedAt = 0, targetAddresses = [], matcher } = {}) {
    const deadline = Date.now() + timeoutMs;
    const targets = new Set(targetAddresses.filter(Boolean).map((value) => String(value).toLowerCase()));
    const seen = new Set();
    let lastCount = 0;
    while (Date.now() < deadline) {
      const messages = await this.getMessages(sessionId);
      lastCount = messages.length;
      for (const message of messages) {
        const id = messageId(message);
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        const date = Date.parse(messageDate(message));
        if (startedAt && !Number.isNaN(date) && date < startedAt) continue;
        const text = messageText(message);
        const recipients = collectStrings([message.toAddr, message.headerTo]).map((value) => value.toLowerCase());
        const targeted = !targets.size || recipients.some((value) => [...targets].some((target) => value.includes(target)));
        if (!targeted && targets.size) continue;
        const match = matcher ? matcher({ message, text, html: String(message.html || ''), targeted }) : { message, text, html: String(message.html || '') };
        if (match) return { ...match, message, text, targeted };
      }
      await new Promise((resolve) => setTimeout(resolve, 3500));
    }
    throw new Error('DropMail polling timed out after ' + Math.round(timeoutMs / 1000) + 's (messages=' + lastCount + ')');
  }
}

module.exports = { DropMailClient, messageText, messageDate, messageId };
