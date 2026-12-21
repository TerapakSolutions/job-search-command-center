/** @jest-environment node */
import type { GeminiResponse } from './geminiVertex.js';
import { checkMarketTopic, readMarketContext, safeMarketTopic } from './marketContext.js';

// Invented companies, sources and findings throughout.

describe('checkMarketTopic', () => {
  it.each([
    ['platform engineer hiring', [], { topic: 'platform engineer hiring' }],
    ['platform engineer 2026', [], { refused: 'has_digit' }],
    ['platform engineer #hiring', [], { refused: 'other_characters' }],
    ['engineer ' + 'hiring '.repeat(12), [], { refused: 'too_long' }],
    ['hiring', [], { refused: 'word_count' }],
    ['platform engineer hiring jobs market trends demand outlook now', [], { refused: 'word_count' }],
    ['zorbish engineer quixle hiring', [], { refused: 'off_list, 2 of 4 words' }],
    ['swift developer jobs', ['Swift Harbor Freight'], { refused: 'company' }],
    // The new words must stay out of the company check's ordinary words.
    ['engineering leadership hiring', ['Leadership Lantern'], { refused: 'company' }],
    ['saas sales hiring', ['Saas Harbor'], { refused: 'company' }],
    // An unusual company name is reported as company, not as a missing word.
    ['quillmark engineer hiring', ['Quillmark'], { refused: 'company' }],
  ])('%p with companies %p gives %p, and the reason never holds the topic', (topic, companies, expected) => {
    const checked = checkMarketTopic(topic, companies);
    expect(checked).toEqual(expected);
    if ('refused' in checked) for (const word of topic.split(' ')) if (word.length > 3) expect(checked.refused).not.toContain(word);
  });

  it.each([
    'engineering leadership hiring',
    'solution architect hiring',
    'insurtech hiring',
    'recruiter response times',
    'saas sales hiring',
    'quarterly hiring outlook',
    ...'leader leaders healthtech edtech proptech regtech directors architects quarter'.split(' ').map((w) => `${w} hiring`),
  ])('allows %p', (topic) => {
    expect(checkMarketTopic(topic, [])).toEqual({ topic });
  });
});

describe('safeMarketTopic', () => {
  it.each([
    ['a first name', 'Dana engineer hiring'],
    ['a first name in small letters', 'dana engineer hiring'],
    ['a full name in capitals', 'DANA WHITLOW engineer hiring'],
    ['a name after a comma', 'engineer hiring, Whitlow'],
    ['a name after a slash', 'engineer/Whitlow hiring'],
    ['a name in brackets', 'engineer hiring (Whitlow)'],
    ['a place', 'engineer hiring in Portland'],
    ['a company not in the pipeline', 'Brightwave engineer hiring'],
    ['an abbreviation the list does not have', 'Mgr engineer hiring'],
    ['a made-up word', 'zorblat engineer hiring'],
  ])('refuses any word that is not an everyday job word: %s', (_name, topic) => {
    expect(safeMarketTopic(topic, [])).toBeNull();
  });

  it.each([
    ['Pilot', 'pilot jobs'],
    ['Chef', 'chef jobs'],
    ['Swift Inc', 'swift developer jobs'],
    ['Ruby Labs', 'ruby developer jobs'],
    ['Nurse Co', 'nurse jobs'],
    ['Hotel Group', 'hotel jobs'],
    ['Swift Harbor Freight', 'swift developer jobs'], // its telling word is a job word, not its whole name
    ['Swïft Co', 'swift developer jobs'], // accents are folded
    ['Swïft Harbor Freight', 'swift developer jobs'], // the accent is stripped, not just split off
    ['R', 'R developer hiring'], // one letter: only the whole-name rule catches it
  ])('still refuses a company named %p, though its name is a job word: %p', (company, topic) => {
    expect(safeMarketTopic(topic, [company])).toBeNull();
    expect(safeMarketTopic(topic, [])).toBe(topic); // control: allowed when it isn't in the pipeline
  });

  it.each([
    'cybersecurity analyst hiring',
    'generative AI engineer demand',
    'LLM engineer jobs',
    'remote vs hybrid hiring',
    'kubernetes engineer salary',
    'video game developer jobs',
    'account executive hiring',
    'tech hiring freeze',
    'help desk technician jobs',
    'nurse shortage',
    'job market signals',
    'current tech job market',
    'labor market trends',
    'front end developer hiring',
    'work from home jobs',
    'state of tech hiring',
    'VP engineering hiring',
    'Sr Java developer hiring',
    'Jr Python developer jobs',
    'SRE hiring',
    'holiday hiring slowdown',
    'senior software engineer hiring',
    'registered nurse demand',
    'entry level data analyst jobs',
    'python developer salary trends',
    'remote product manager openings',
    'teacher job market',
    'truck driver demand',
    'accountant hiring outlook',
  ])('allows a topic made only of everyday job words: %p', (topic) => {
    expect(safeMarketTopic(topic, [])).toBe(topic);
  });

  it.each([
    ['U.S. software engineer hiring', 'US software engineer hiring'],
    ['hiring in the U.S.', 'hiring in the US'],
    ['U.S.A. nurse demand', 'USA nurse demand'],
  ])('reads %p as one word', (topic, expected) => {
    expect(safeMarketTopic(topic, [])).toBe(expected);
  });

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
