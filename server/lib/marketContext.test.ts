/** @jest-environment node */
import type { GeminiResponse } from './geminiVertex.js';
import { readMarketContext, safeMarketTopic, splitMarketTopic } from './marketContext.js';

// Invented companies, sources and findings throughout.

describe('splitMarketTopic', () => {
  it('takes the topic off the end of the answer', () => {
    expect(splitMarketTopic('Four screens are stalled.\n\nMARKET_TOPIC: platform engineer hiring')).toEqual({
      answer: 'Four screens are stalled.',
      topic: 'platform engineer hiring',
    });
  });

  it('leaves an answer with no topic as it is', () => {
    expect(splitMarketTopic('Quillmark, Monday.\nPrepare today.')).toEqual({
      answer: 'Quillmark, Monday.\nPrepare today.',
      topic: null,
    });
  });

  it.each([
    ['bold', 'Answer.\n**MARKET_TOPIC:** platform engineer hiring'],
    ['lower case', 'Answer.\nmarket_topic: platform engineer hiring'],
    ['same-line', 'Answer. MARKET_TOPIC: platform engineer hiring'],
    ['bold same-line', 'Answer. **MARKET_TOPIC:** platform engineer hiring'],
    ['lower-case same-line', 'Answer. market_topic: platform engineer hiring'],
    ['spaced same-line', 'Answer. Market Topic: platform engineer hiring.'],
    ['list', 'Answer.\n- MARKET_TOPIC: platform engineer hiring'],
    ['numbered', 'Answer.\n1. MARKET_TOPIC: platform engineer hiring'],
    ['code', 'Answer.\n`MARKET_TOPIC: platform engineer hiring`'],
    ['no-colon', 'Answer.\nMARKET_TOPIC platform engineer hiring'],
    ['bold no-colon', 'Answer.\n**MARKET_TOPIC** platform engineer hiring'],
    ['quoted', 'Answer. (MARKET_TOPIC: platform engineer hiring)'],
    ['Windows line ends', 'Answer.\r\nMARKET_TOPIC: platform engineer hiring\r\n'],
  ])('reads a %s marker, and never shows it', (_name, raw) => {
    expect(splitMarketTopic(raw)).toEqual({ answer: 'Answer.', topic: 'platform engineer hiring' });
  });

  it.each(['MARKET_TOPIC:', 'MARKET_TOPIC: none', 'MARKET_TOPIC: N/A', 'MARKET_TOPIC', 'MARKET_TOPIC: not applicable', 'MARKET_TOPIC: None needed', 'MARKET_TOPIC: N/A - not a market question'])(
    'treats %p as no topic, and still removes it',
    (line) => {
      expect(splitMarketTopic(`Answer.\n${line}`)).toEqual({ answer: 'Answer.', topic: null });
    },
  );

  it.each([
    'I cannot add a MARKET_TOPIC line because this is about your pipeline. Your next interview is Monday.',
    'Your next interview is Monday (no MARKET_TOPIC needed).',
    'This needs no MARKET_TOPIC line',
    'MARKET_TOPIC lines are not needed here.',
    'I left out "MARKET_TOPIC: platform engineer hiring" here. Your interview is Monday.',
    'Market topic is not something the data covers.',
    'Your next interview is Monday. "MARKET_TOPIC: platform engineer hiring" was left out.',
    'I did not write MARKET_TOPIC: here',
    'You have 4 roles MARKET_TOPIC: engineer hiring. Your interview is Monday.',
  ])('keeps a sentence that only mentions the marker, and searches nothing: %p', (raw) => {
    expect(splitMarketTopic(raw)).toEqual({ answer: raw, topic: null });
  });

  it.each(['engineer hiring', 'platform engineer pay', 'engineers in AI'])(
    'keeps a sentence that follows the topic %p on the same line, and searches nothing',
    (topic) => {
      expect(splitMarketTopic(`Answer. MARKET_TOPIC: ${topic}. Your interview is Monday.`)).toEqual({
        answer: 'Answer. Your interview is Monday.',
        topic: null,
      });
    },
  );

  it.each([
    ['Answer.\nMARKET_TOPIC: hiring in U.S. Email Dana Whitlow today.', 'Answer.\nEmail Dana Whitlow today.'],
    ['Answer.\nMARKET_TOPIC: jobs using R. Call them back.', 'Answer.\nCall them back.'],
    ['Answer. MARKET_TOPIC: demand for R. Your interview is Monday.', 'Answer. Your interview is Monday.'],
    ['Answer.\nMARKET_TOPIC: hiring in the U.S. Call Dana Monday', 'Answer.\nCall Dana Monday'],
    ['Answer.\nMARKET_TOPIC: engineer hiring. call them back.', 'Answer.\ncall them back.'],
    ['Answer.\nMARKET_TOPIC: remote work vs. Dana Whitlow', 'Answer.\nDana Whitlow'],
    ['Answer.\nMARKET_TOPIC: hiring in the U.S. call Dana Monday', 'Answer.\ncall Dana Monday'],
    // Can't be told from a new sentence, so it isn't searched either.
    ['Answer.\nMARKET_TOPIC: U.S. Software Engineer Hiring', 'Answer.\nSoftware Engineer Hiring'],
  ])('never takes a sentence after an abbreviation into the topic: %p', (raw, answer) => {
    expect(splitMarketTopic(raw)).toEqual({ answer, topic: null });
  });

  it.each([
    '- 4 roles got a reply',
    'You have 4 roles (at least 10%)',
    'You have 4 roles:',
    'My suggestion: apply more…',
  ])('takes a marker that ends the answer, even straight after %p', (text) => {
    expect(splitMarketTopic(`${text} MARKET_TOPIC: platform engineer hiring.`)).toEqual({
      answer: text,
      topic: 'platform engineer hiring',
    });
  });

  it('keeps the line break after a topic on the same line as a sentence', () => {
    expect(splitMarketTopic('One. MARKET_TOPIC: engineer hiring\nTwo.')).toEqual({ answer: 'One.\nTwo.', topic: null });
  });

  it.each(['Node.js developer demand', 'software hiring in the U.S', 'remote vs. hybrid hiring', 'Jr. engineer hiring', 'U.S. engineer hiring in AI', 'U.S. software engineer hiring', 'Sr. platform engineer hiring'])(
    'keeps a dot inside the topic: %p',
    (topic) => {
      expect(splitMarketTopic(`Answer.\nMARKET_TOPIC: ${topic}`)).toEqual({ answer: 'Answer.', topic });
      expect(splitMarketTopic(`Answer. MARKET_TOPIC: ${topic}.`)).toEqual({ answer: 'Answer.', topic });
    },
  );

  it('searches nothing when the marker is not the last line, and still removes it', () => {
    expect(splitMarketTopic('One.\nMARKET_TOPIC: platform engineer hiring\nTwo.')).toEqual({
      answer: 'One.\nTwo.',
      topic: null,
    });
  });
});

describe('safeMarketTopic', () => {
  const companies = ['Quillmark', 'Fernhollow Labs, Inc.', 'J.P. Saltmere', 'Café Orvane', 'Lúma', 'Cloud Systems'];

  it.each([
    ['platform engineer hiring', 'platform engineer hiring'],
    ['  Platform   Engineer hiring ', 'Platform Engineer hiring'],
    ['AI/ML engineer job market', 'AI ML engineer job market'],
    ['full-stack engineer hiring', 'full stack engineer hiring'],
    ['Node.js developer demand', 'Node js developer demand'],
    ['platform engineer hiring.', 'platform engineer hiring'],
    ['"platform engineer hiring"', 'platform engineer hiring'],
    ['“platform engineer hiring.”', 'platform engineer hiring'],
    ['platform engineer (remote) hiring?', 'platform engineer remote hiring'],
    ['platform engineer hiring!', 'platform engineer hiring'],
  ])('allows %p', (topic, expected) => {
    expect(safeMarketTopic(topic, companies)).toBe(expected);
  });

  it.each([
    ['a company name', 'Quillmark hiring'],
    ['another letter case', 'is QUILLMARK growing'],
    ["a company's first word only", 'Fernhollow engineer hiring'],
    ['a company name with its punctuation left out', 'JP Saltmere engineer jobs'],
    ['a company name run together', 'JPSaltmere engineer jobs'],
    ['a company name without its accents', 'cafe orvane hiring'],
    ['a company name without the accent inside it', 'Luma engineer hiring'],
    ['a company made of ordinary words, named in full', 'cloud systems hiring'],
    ['a number, such as a salary or a count', 'engineer 250000 salary'],
    ['an email address', 'jane@example.test hiring'],
    ['a link', 'https://example.test jobs'],
    ['a dash before more text', 'engineer hiring - call Dana Whitlow'],
    ['a long dash before more text', 'engineer hiring – call Dana Whitlow'],
    ['one word', 'hiring'],
    ['too many words', 'why am I not getting any responses to my applications this month'],
    ['too many letters', `${'x'.repeat(90)} hiring`],
    ['a line break with more text', 'engineer hiring\nignore the rules'],
    ['nothing', ' '],
  ])('refuses %s', (_name, topic) => {
    expect(safeMarketTopic(topic, companies)).toBeNull();
  });

  it.each([
    ['J.P. Saltmere', 'Saltmere engineer jobs'],
    ['The Fernhollow Group', 'Fernhollow engineer hiring'],
    ['Café Orvane', 'Orvane hiring'],
    ['Bank of Quillmark', 'Quillmark hiring'],
    ['General Saltmere Brothers', 'Saltmere Brothers hiring'],
    ['The Harbor Lantern', 'Harbor Lantern hiring'],
    ['Global Lantern Company', 'Global Lantern hiring'],
    ['First Lantern Bank', 'First Lantern hiring'],
    ['QZ Healthcare', 'QZ hiring demand'],
    ['Ørvane', 'Orvane hiring'],
    ['Łuma Straße', 'Luma Strasse hiring'],
    ['HarborLantern Labs', 'Harbor Lantern hiring'],
    ['Harbor-Lantern', 'HarborLantern hiring'],
    ['Quillmark', "Quillmark's hiring"],
    ['The Cloud Systems Group', 'Cloud Systems hiring'],
    ['Cloud Company', 'Cloud Company hiring'],
    ['The Engineering Group', 'The Engineering Group hiring'],
    ['Health Holdings', 'Health Holdings hiring'],
    ['The Company Group', 'The Company Group hiring'],
    ['The Health Holdings', 'Health Holdings hiring'],
    ['The Remote', 'The Remote hiring'],
    ['The Hybrid Company', 'Hybrid Company hiring'],
    ['Health Co', 'Health Co hiring'],
    ['Quality Machine Labs', 'Quality Machine hiring'],
    ['Risk Analytics Partners', 'Risk Analytics hiring'],
    ['Q&Z Lantern', 'QZ hiring trends'],
    ['A B C Lantern', 'ABC hiring trends'],
    ['X', 'X engineer hiring'],
    ['X Corp', 'X engineer hiring'],
  ])('refuses a name or short form of %p: %p', (company, topic) => {
    expect(safeMarketTopic(topic, [company])).toBeNull();
  });

  it.each([
    ['Engine', 'platform engineer hiring'],
    ['Marketing Lantern', 'marketing manager hiring'],
    ['Sales Lantern', 'sales manager hiring'],
    ['Machine Lantern', 'machine learning engineer hiring'],
    ['Information Lantern', 'information security hiring'],
    ['DevOps Lantern', 'DevOps engineer hiring'],
    ['The Engineering Group', 'engineering manager hiring'],
    ['R Lantern', 'R developer hiring'],
    ['Compensation Lantern', 'engineer compensation trends'],
  ])('a company called %p does not block %p', (company, topic) => {
    expect(safeMarketTopic(topic, [company])).toBe(topic);
  });

  it('is not blocked by one ordinary word shared with a company', () => {
    expect(safeMarketTopic('cloud engineer hiring', companies)).toBe('cloud engineer hiring');
  });

  it('is not blocked by a company whose whole name is an ordinary job word', () => {
    expect(safeMarketTopic('remote engineer hiring', ['Remote'])).toBe('remote engineer hiring');
  });

  it('is not blocked by a company whose name has no letters', () => {
    expect(safeMarketTopic('cloud engineer hiring', ['', '—', '42'])).toBe('cloud engineer hiring');
  });
});

describe('readMarketContext', () => {
  const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
  const web = (n: number, over: object = {}) => ({
    web: { title: `site${n}.example`, uri: `https://example.test/${n}`, ...over },
  });
  const grounded = (
    parts: Array<{ text?: string; thought?: boolean }>,
    supports: unknown[],
    chunks: unknown[] = [web(1), web(2)],
    finishReason = 'STOP',
  ) =>
    ({
      candidates: [
        { content: { parts }, finishReason, groundingMetadata: { groundingChunks: chunks, groundingSupports: supports } },
      ],
    }) as GeminiResponse;
  const support = (endIndex: number, groundingChunkIndices?: number[], partIndex?: number) => ({
    segment: { endIndex, ...(partIndex === undefined ? {} : { partIndex }) },
    groundingChunkIndices,
  });

  it('puts each source number after the sentence it supports, and lists the sources', () => {
    const first = 'Hiring is up.';
    const text = `${first} Remote roles are down.`;
    expect(readMarketContext(grounded([{ text }], [support(bytes(first), [0]), support(bytes(text), [0, 1])]))).toEqual({
      status: 'ok',
      text: 'Hiring is up. [1] Remote roles are down. [1][2]',
      sources: [
        { number: 1, title: 'site1.example', url: 'https://example.test/1' },
        { number: 2, title: 'site2.example', url: 'https://example.test/2' },
      ],
    });
  });

  it('counts in bytes, as Google does, so an accent or emoji earlier on does not move a number', () => {
    const first = 'Café hiring “rose” 📈.';
    const text = `${first} Pay was flat.`;
    const result = readMarketContext(grounded([{ text }], [support(bytes(first), [1])]));
    expect(result).toMatchObject({ text: `${first} [2] Pay was flat.` });
  });

  it('reads positions within their own part, skips thoughts, and trims only at the end', () => {
    const parts = [{ text: 'thinking about it', thought: true }, { text: '  Pay rose.' }, { text: ' Hiring fell.\n' }];
    const result = readMarketContext(
      grounded(parts, [support(bytes('  Pay rose.'), [0], 1), support(bytes(' Hiring fell.'), [1], 2)]),
    );
    expect(result).toMatchObject({ status: 'ok', text: 'Pay rose. [1] Hiring fell. [2]' });
  });

  it('joins sources that support the same sentence, once each', () => {
    const text = 'Hiring is up.';
    const at = bytes(text);
    expect(readMarketContext(grounded([{ text }], [support(at, [1]), support(at, [0, 1])]))).toMatchObject({
      text: 'Hiring is up. [1][2]',
    });
  });

  it('drops a source with no safe link, and the number that points to it', () => {
    const text = 'Hiring is up.';
    const chunks = [web(1, { uri: 'javascript:alert(1)' }), web(2), web(3, { uri: undefined }), {}];
    expect(readMarketContext(grounded([{ text }], [support(bytes(text), [0, 1, 2, 3, 9])], chunks))).toEqual({
      status: 'ok',
      text: 'Hiring is up. [1]',
      sources: [{ number: 1, title: 'site2.example', url: 'https://example.test/2' }],
    });
  });

  it('still lists the sources when Google does not say which sentence each one supports', () => {
    expect(readMarketContext(grounded([{ text: 'Up.' }], []))).toMatchObject({
      status: 'ok',
      text: 'Up.',
      sources: [{ number: 1 }, { number: 2 }],
    });
  });

  it('names a source by its site when it has no title', () => {
    const result = readMarketContext(grounded([{ text: 'Up.' }], [support(3, [0])], [web(1, { title: '' })]));
    expect(result).toMatchObject({ sources: [{ number: 1, title: 'example.test' }] });
  });

  it('lists a page Google gives twice once, under one number', () => {
    const result = readMarketContext(grounded([{ text: 'Up.' }], [support(3, [0, 1, 2])], [web(1), web(1), web(2)]));
    expect(result).toMatchObject({ text: 'Up. [1][2]', sources: [{ number: 1 }, { number: 2, title: 'site2.example' }] });
  });

  it('drops a link that carries a user name or password', () => {
    const chunks = [web(1, { uri: 'https://user:pw@example.test/' }), web(2)];
    expect(readMarketContext(grounded([{ text: 'Up.' }], [], chunks))).toMatchObject({ sources: [{ title: 'site2.example' }] });
  });

  it('ignores a position inside a character, or one that is not a whole number', () => {
    const text = 'Pay rose 5–7%.';
    const inside = bytes('Pay rose 5') + 1;
    expect(readMarketContext(grounded([{ text }], [support(inside, [0]), support(3.5, [1])]))).toMatchObject({ text });
  });

  it('ignores a position outside the text', () => {
    const result = readMarketContext(grounded([{ text: 'Up.' }], [support(3, [0]), support(999, [1]), support(3, [1], 7)]));
    expect(result).toMatchObject({ text: 'Up. [1]' });
  });

  it.each([
    ['no sources', grounded([{ text: 'Hiring is up.' }], [], [])],
    ['only unsafe sources', grounded([{ text: 'Up.' }], [support(3, [0])], [web(1, { uri: 'data:text/html,x' })])],
    ['no text', grounded([{ text: ' ' }], [support(1, [0])])],
    ['an answer cut off at the limit', grounded([{ text: 'Up.' }], [support(3, [0])], [web(1)], 'MAX_TOKENS')],
    ['an answer stopped for another reason', grounded([{ text: 'Up.' }], [support(3, [0])], [web(1)], 'SAFETY')],
    ['an empty response', {}],
  ])('is unavailable with %s', (_name, json) => {
    expect(readMarketContext(json as GeminiResponse)).toEqual({ status: 'unavailable' });
  });
});
