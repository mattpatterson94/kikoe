// app.js self-executes on import (reads the page-context config, detects the
// site, and starts the listener once a review/lesson/quiz page is detected).
// Each test re-imports it fresh with vi.resetModules() so the top-level setup
// runs again against that test's DOM/location/globals.
//
// init() no longer awaits the dictionary fetch before starting the listener
// (see dict.js) — it starts synchronously and the mocked fetch below just
// needs to resolve without throwing.

function stubReviewPage() {
  vi.stubGlobal('location', {
    hostname: 'www.wanikani.com',
    href: 'https://www.wanikani.com/subjects/review',
    pathname: '/subjects/review',
    hash: '',
  });
}

function stampConfig(overrides = {}) {
  const config = {
    settings: {},
    base: '',
    hasApiToken: false,
    ...overrides,
  };
  document.documentElement.dataset.kikoeConfig = JSON.stringify(config);
}

function stubDictionaryFetch() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
}

async function importApp() {
  await import('../src/app');
  await vi.waitFor(() => {
    if (!document.getElementById('kikoe-idle-label')) throw new Error('idle indicator not shown yet');
  });
}

// app.ts registers window/document listeners when it starts and never removes
// them, which is right in a real session but leaks between tests: window and
// document outlive vi.resetModules(), so a blur dispatched by a later test also
// runs every earlier test's handler. Those stale closures carry their own page
// state and resolve the indicator by ID against the *current* DOM, so they
// happily overwrite the label the test under examination just set. Track what
// each test registers and unregister it afterwards.
const trackedListeners = [];
const restoreAddEventListener = [];

function trackListeners(target) {
  const real = target.addEventListener.bind(target);
  target.addEventListener = (type, fn, opts) => {
    trackedListeners.push([target, type, fn, opts]);
    real(type, fn, opts);
  };
  restoreAddEventListener.push(() => { target.addEventListener = real; });
}

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-kikoe-config');
  trackListeners(window);
  trackListeners(document);
  stubReviewPage();
  stubDictionaryFetch();
});

afterEach(() => {
  for (const undo of restoreAddEventListener.splice(0)) undo();
  for (const [target, type, fn, opts] of trackedListeners.splice(0)) {
    target.removeEventListener(type, fn, opts);
  }
  vi.unstubAllGlobals();
});

describe('startListener with no Web Speech support', () => {
  test('shows an unsupported-browser indicator instead of throwing', async () => {
    // No webkitSpeechRecognition global at all — createRecognition returns null.
    stampConfig();

    await expect(importApp()).resolves.not.toThrow();

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toMatch(/not supported/i);
    expect(document.getElementById('kikoe-idle').classList.contains('kikoe-chip-error')).toBe(true);
  });
});

describe('startListener recognition error handling', () => {
  // createRecognition wraps recognition.start/stop in its own safeStart/
  // safeStop before returning the same object, so the spies must live under
  // different names (nativeStart/nativeStop) to still observe native calls.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  test('denied mic permission shows mic-denied and stops the restart loop', async () => {
    stampConfig();
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const callsBeforeError = native.nativeStart.mock.calls.length;
    native.onerror({ error: 'not-allowed' });
    native.onend();

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toMatch(/microphone access denied/i);
    // onend must not restart after a fatal, permission-style error.
    expect(native.nativeStart.mock.calls.length).toBe(callsBeforeError);
  });

  test('missing microphone shows no-mic and stops the restart loop', async () => {
    stampConfig();
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const callsBeforeError = native.nativeStart.mock.calls.length;
    native.onerror({ error: 'audio-capture' });
    native.onend();

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toMatch(/no microphone found/i);
    expect(native.nativeStart.mock.calls.length).toBe(callsBeforeError);
  });

  test('network error shows reconnecting and does not crash', async () => {
    stampConfig();
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onerror({ error: 'network' });

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toMatch(/reconnecting/i);
  });
});

describe('startListener proactive microphone permission check', () => {
  // Same MockSpeechRecognition shape as the error-handling describe above —
  // kept local so instance lists don't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
    // jsdom's document.hasFocus() defaults to false, which reads as a
    // blurred/backgrounded tab to isPageActive() and short-circuits
    // updateRecognitionForPageActivity straight to 'paused' — pin the tab as
    // foregrounded so these tests exercise the permission-driven states.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    delete navigator.permissions;
    vi.restoreAllMocks();
  });

  test('flags an already-revoked permission before recognition ever errors', async () => {
    const status = { state: 'denied', onchange: null };
    navigator.permissions = { query: vi.fn(() => Promise.resolve(status)) };
    stampConfig();

    await importApp();

    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => expect(label.textContent).toMatch(/microphone access denied/i));
  });

  test('a permission revoked mid-session overrides the optimistic "Listening" restore', async () => {
    const status = { state: 'granted', onchange: null };
    navigator.permissions = { query: vi.fn(() => Promise.resolve(status)) };
    stampConfig({ hasApiToken: true });

    await importApp();
    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => expect(navigator.permissions.query).toHaveBeenCalled());

    status.state = 'denied';
    status.onchange();
    expect(label.textContent).toMatch(/microphone access denied/i);

    // A stray call to restoreIdleIndicator's caller (e.g. a late recognition
    // result) must not overwrite the denial — see #78.
    window.dispatchEvent(new Event('focus'));
    expect(label.textContent).toMatch(/microphone access denied/i);
  });

  test('recovers and resumes recognition once permission is granted again', async () => {
    const status = { state: 'denied', onchange: null };
    navigator.permissions = { query: vi.fn(() => Promise.resolve(status)) };
    stampConfig({ hasApiToken: true });

    await importApp();
    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => expect(label.textContent).toMatch(/microphone access denied/i));

    const native = MockSpeechRecognition.instances[0];
    const callsBeforeGrant = native.nativeStart.mock.calls.length;

    status.state = 'granted';
    status.onchange();

    expect(label.textContent).toMatch(/listening/i);
    expect(native.nativeStart.mock.calls.length).toBeGreaterThan(callsBeforeGrant);
  });

  test('clicking the indicator while denied does not block the later automatic recovery', async () => {
    const status = { state: 'denied', onchange: null };
    navigator.permissions = { query: vi.fn(() => Promise.resolve(status)) };
    stampConfig({ hasApiToken: true });

    await importApp();
    const chip = document.getElementById('kikoe-idle');
    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => expect(label.textContent).toMatch(/microphone access denied/i));

    // A user poking at the (visibly inert) chip while denied must not set an
    // explicit mute that would later block watchMicPermission's recovery.
    chip.click();
    expect(label.textContent).toMatch(/microphone access denied/i);

    status.state = 'granted';
    status.onchange();

    expect(label.textContent).toMatch(/listening/i);
  });

  test('does not keep retrying recognition.start() while permission stays denied', async () => {
    const status = { state: 'denied', onchange: null };
    navigator.permissions = { query: vi.fn(() => Promise.resolve(status)) };
    stampConfig({ hasApiToken: true });

    await importApp();
    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => expect(label.textContent).toMatch(/microphone access denied/i));

    const native = MockSpeechRecognition.instances[0];
    const callsWhileDenied = native.nativeStart.mock.calls.length;

    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(native.nativeStart.mock.calls.length).toBe(callsWhileDenied);
    expect(label.textContent).toMatch(/microphone access denied/i);
  });
});

describe('startListener pending transcript retry on the initial card', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  function setReviewCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">下</div>
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">Meaning</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  // Mimics the shape recognition.js expects from a native SpeechRecognition
  // result: an array-like of alternatives with an isFinal flag.
  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  // Intercepts the content-script subject request so the test controls
  // exactly when (and whether) it resolves, instead of racing a real fetch.
  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  test('an answer spoken before the initial subjects arrive is submitted once they do', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const subjectRequest = interceptSubjectRequest();

    await importApp();
    await subjectRequest.ready;

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('below')] });

    const userResponse = document.getElementById('user-response');
    // Subjects haven't arrived yet — nothing should be submitted.
    expect(userResponse.value).toBe('');

    subjectRequest.respond([{
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    await vi.waitFor(() => {
      if (userResponse.value !== 'below') throw new Error('not submitted yet');
    });
    expect(userResponse.value).toBe('below');
  });

  test('does not double-submit if the user speaks again after the retry succeeds', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const subjectRequest = interceptSubjectRequest();

    await importApp();
    await subjectRequest.ready;

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('below')] });

    subjectRequest.respond([{
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    const userResponse = document.getElementById('user-response');
    await vi.waitFor(() => {
      if (userResponse.value !== 'below') throw new Error('not submitted yet');
    });

    native.onresult({ resultIndex: 0, results: [finalResult('under')] });
    expect(userResponse.value).toBe('below');
  });

  test('submits the same answer on the next card before the card watcher debounce finishes', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const firstRequest = interceptSubjectRequest();

    await importApp();
    await firstRequest.ready;
    firstRequest.respond([{
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    const native = MockSpeechRecognition.instances[0];
    const userResponse = document.getElementById('user-response');
    const submitButton = document.querySelector('.quiz-input__submit-button');
    const clickSpy = vi.spyOn(submitButton, 'click');
    await vi.waitFor(() => {
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('subjects not loaded yet');
      }
    });

    native.onresult({ resultIndex: 0, results: [finalResult('below')] });
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // WaniKani has rendered the next prompt, but MutationObserver's 50 ms
    // settling timer has not fired yet. The next card intentionally accepts
    // the exact same spoken answer as the previous one.
    userResponse.value = '';
    const secondRequest = interceptSubjectRequest();
    document.querySelector('.character-header__characters').textContent = '上';
    native.onresult({ resultIndex: 0, results: [finalResult('below')] });

    await secondRequest.ready;
    secondRequest.respond([{
      id: 2, object: 'kanji',
      data: {
        slug: '上', characters: '上',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    await vi.waitFor(() => {
      if (clickSpy.mock.calls.length !== 2) throw new Error('second answer not submitted yet');
    });
    expect(userResponse.value).toBe('below');
  });

  test('switches to Japanese recognition before the next reading card subjects load', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const initialSubject = {
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    };
    // Other app tests leave real MutationObservers alive in jsdom. Answer
    // every request for the initial prompt so a stale observer cannot consume
    // the one-shot interceptor before this app instance receives its data.
    const respondToInitialRequest = (e) => {
      const { prompt, category } = e.detail;
      if (prompt !== '下') return;
      queueMicrotask(() => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
        detail: { prompt, category, subjects: [initialSubject], error: null },
      })));
    };
    document.addEventListener('kikoe:subjectRequest', respondToInitialRequest);

    await importApp();

    const native = MockSpeechRecognition.instances[0];
    await vi.waitFor(() => {
      if (native.lang !== 'en-US') throw new Error('initial language not ready');
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('initial subjects not loaded yet');
      }
    });

    document.querySelector('.character-header__characters').textContent = '寒い';
    document.querySelector('.quiz-input__question-category').textContent = 'Vocabulary';
    document.querySelector('.quiz-input__question-type').textContent = 'Reading';

    // Do not answer the next subject request: reaching ja-JP while that
    // request is still pending proves the language changes before the wait.
    await vi.waitFor(() => {
      if (native.lang !== 'ja-JP') throw new Error('language not changed yet');
    });

    // Let the listener finish cleanly before the test DOM is torn down.
    document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
      detail: {
        prompt: '寒い', category: 'vocabulary', error: null,
        subjects: [{
          id: 2, object: 'vocabulary',
          data: {
            slug: '寒い', characters: '寒い',
            readings: [{ reading: 'さむい', accepted_answer: true }],
            meanings: [{ meaning: 'Cold', accepted_answer: true }],
            auxiliary_meanings: [],
          },
        }],
      },
    }));
    document.removeEventListener('kikoe:subjectRequest', respondToInitialRequest);
  });
});

describe('startListener voice commands', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  function setReviewCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">下</div>
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">Meaning</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  // Mimics the shape recognition.js expects from a native SpeechRecognition
  // result: an array-like of alternatives with an isFinal flag.
  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  // Intercepts the content-script subject request so the test controls
  // exactly when (and whether) it resolves, instead of racing a real fetch.
  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  test.each([
    ['Next.', 'trailing period + capitalized'],
    ['Next', 'capitalized only'],
    ['NEXT', 'all caps'],
    ['next', 'already lowercase'],
    ['next.', 'trailing period'],
    ['ネクスト。', 'katakana with Japanese full-width period'],
    ['次。', 'kanji with Japanese full-width period'],
  ])('"%s" (%s) triggers clickNext', async (transcript) => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const nextButton = document.querySelector('.quiz-input__submit-button');
    const clickSpy = vi.spyOn(nextButton, 'click');

    native.onresult({ resultIndex: 0, results: [finalResult(transcript)] });

    expect(clickSpy).toHaveBeenCalled();
  });

  test('a final result whose top alternative is garbage but whose second is "next" still triggers the command', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const nextButton = document.querySelector('.quiz-input__submit-button');
    const clickSpy = vi.spyOn(nextButton, 'click');

    native.onresult({ resultIndex: 0, results: [finalResult('gibberish nonsense', 'Next.')] });

    expect(clickSpy).toHaveBeenCalled();
  });

  test('commands still work after an answer has been submitted', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const subjectRequest = interceptSubjectRequest();

    await importApp();
    await subjectRequest.ready;

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('below')] });

    subjectRequest.respond([{
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    const userResponse = document.getElementById('user-response');
    await vi.waitFor(() => {
      if (userResponse.value !== 'below') throw new Error('not submitted yet');
    });

    const nextButton = document.querySelector('.quiz-input__submit-button');
    const clickSpy = vi.spyOn(nextButton, 'click');
    native.onresult({ resultIndex: 0, results: [finalResult('Next.')] });

    expect(clickSpy).toHaveBeenCalled();
  });
});

describe('startListener mute/pause control', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
    // jsdom's document.hasFocus() defaults to false (no element is ever
    // focused), which reads as a blurred/backgrounded tab to isPageActive().
    // These tests are about explicit muting, not page-activity, so pin the
    // tab as foregrounded/focused like a real active review session.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  function setReviewCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">下</div>
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">Meaning</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  test.each([
    ['pause'],
    ['stop listening'],
    ['ストップ'],
  ])('saying "%s" mutes recognition and shows the Muted indicator', async (transcript) => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;
    native.onresult({ resultIndex: 0, results: [finalResult(transcript)] });

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Muted');
    expect(native.nativeStop.mock.calls.length).toBeGreaterThan(stopsBefore);
  });

  test('clicking the idle indicator toggles mute then resume', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const indicator = document.getElementById('kikoe-idle');
    const label = document.getElementById('kikoe-idle-label');

    const startsBefore = native.nativeStart.mock.calls.length;
    indicator.click();
    expect(label.textContent).toBe('Muted');

    indicator.click();
    expect(label.textContent).toBe('Listening');
    expect(native.nativeStart.mock.calls.length).toBeGreaterThan(startsBefore);
  });

  test('clicking the indicator with no API token asks for the API token page instead of muting', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: false });
    await importApp();

    const indicator = document.getElementById('kikoe-idle');
    const label = document.getElementById('kikoe-idle-label');
    await vi.waitFor(() => {
      if (label.textContent !== '⚠ No API token') throw new Error('not in no-token state yet');
    });

    const openTokenPage = vi.fn();
    document.addEventListener('kikoe:openApiTokenPage', openTokenPage);
    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;
    indicator.click();
    document.removeEventListener('kikoe:openApiTokenPage', openTokenPage);

    expect(openTokenPage).toHaveBeenCalledTimes(1);
    expect(label.textContent).toBe('⚠ No API token');
    expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);
  });

  test('a muted mic stays muted across a tab blur/focus cycle', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('pause')] });

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Muted');

    const startsBeforeBlur = native.nativeStart.mock.calls.length;
    document.hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event('blur'));
    document.hasFocus.mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));

    // Blur/focus must not silently un-mute an explicit user mute.
    expect(label.textContent).toBe('Muted');
    expect(native.nativeStart.mock.calls.length).toBe(startsBeforeBlur);
  });

  test('window blur pauses recognition on a desktop (fine-pointer) device', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    document.hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event('blur'));

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Paused');
    expect(native.nativeStop.mock.calls.length).toBeGreaterThan(stopsBefore);

    document.hasFocus.mockReturnValue(true);
  });

  // Minimal stand-in for window.visualViewport, which jsdom has none of. Only
  // the height and its resize notifications matter to the keyboard observer.
  function stubVisualViewport(height = 1000) {
    const listeners = [];
    const vv = {
      height,
      offsetTop: 0,
      addEventListener(type, fn) { if (type === 'resize') listeners.push(fn); },
      resizeTo(next) { vv.height = next; listeners.forEach(fn => fn()); },
    };
    vi.stubGlobal('visualViewport', vv);
    return vv;
  }

  test('a quick keyboard-dismiss blur/focus on a touch-primary device does not pause recognition', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    vi.useFakeTimers();
    try {
      document.hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      document.hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(1000);

      const label = document.getElementById('kikoe-idle-label');
      expect(label.textContent).toBe('Listening');
      expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  // A blur with no keyboard behind it (e.g. iPad Split View, where the page
  // stays fully visible but focus moves to the app alongside it) still needs
  // to pause once the grace window elapses — otherwise the mic keeps listening
  // while the user's attention is on another app.
  test('a sustained window blur on a touch-primary device still pauses recognition', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    stubVisualViewport();
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    vi.useFakeTimers();
    try {
      document.hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));

      const label = document.getElementById('kikoe-idle-label');
      expect(label.textContent).toBe('Listening');

      vi.advanceTimersByTime(600);
      expect(label.textContent).toBe('Paused');
      expect(native.nativeStop.mock.calls.length).toBeGreaterThan(stopsBefore);
    } finally {
      vi.useRealTimers();
      document.hasFocus.mockReturnValue(true);
    }
  });

  // The real #79 case, and what the original grace-window fix got wrong: the
  // keyboard-dismiss blur never clears. document.hasFocus() stays false until
  // the user taps something, which on a hands-free review is never — so the
  // grace window only ever delayed the pause. What has to settle it is *why*
  // focus went away, which the visual viewport growing back answers.
  test('a keyboard-dismiss blur that never clears does not pause recognition', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const viewport = stubVisualViewport(600); // keyboard up
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;
    const label = document.getElementById('kikoe-idle-label');

    vi.useFakeTimers();
    try {
      // Dismissing the keyboard: focus leaves the document first and stays
      // gone, then the keyboard finishes retracting and the viewport grows.
      document.hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(200);
      viewport.resizeTo(1000);

      vi.advanceTimersByTime(600);
      expect(label.textContent).toBe('Listening');
      expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);

      // And it must stay listening: isPageActive() is re-read on every later
      // update, so a stuck hasFocus() would otherwise re-pause here.
      document.dispatchEvent(new Event('visibilitychange'));
      expect(label.textContent).toBe('Listening');
      expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);
    } finally {
      vi.useRealTimers();
      document.hasFocus.mockReturnValue(true);
    }
  });

  // Where the keyboard can't be observed there is no way to tell the two apart,
  // and stranding a hands-free session on "Paused" is the worse failure.
  test('without a visual viewport to consult, a touch blur does not pause', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    vi.stubGlobal('visualViewport', undefined);
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    vi.useFakeTimers();
    try {
      document.hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(2000);

      expect(document.getElementById('kikoe-idle-label').textContent).toBe('Listening');
      expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);
    } finally {
      vi.useRealTimers();
      document.hasFocus.mockReturnValue(true);
    }
  });

  test('visibilitychange to hidden still pauses recognition on a touch-primary device', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Paused');
    expect(native.nativeStop.mock.calls.length).toBeGreaterThan(stopsBefore);

    // document.hidden is a getter spy, not a stubbed global — unstubAllGlobals
    // (the file's afterEach) won't undo it, so restore it here or every test
    // that runs after this one in the file sees a permanently hidden page.
    hiddenSpy.mockRestore();
  });
});

describe('startListener BunPro Reveal & Grade cards', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
    vi.stubGlobal('location', {
      hostname: 'bunpro.jp',
      href: 'https://bunpro.jp/study',
      pathname: '/study',
      hash: '',
    });
  });

  function addMetadata(overrides = {}) {
    const el = document.createElement('div');
    el.id = 'quiz-metadata-element';
    const attrs = {
      'data-meta-loc': 'review',
      'data-meta-is-correct': 'false',
      'data-meta-is-post-attempt': 'false',
      'data-meta-info': JSON.stringify({ id: 806, type: 'grammar' }),
      'data-meta-input-mode': 'flashcard',
      'data-meta-question-mode': 'flashcard',
      ...overrides,
    };
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.body.appendChild(el);
    return el;
  }

  function addButton(text) {
    const button = document.createElement('button');
    button.textContent = text;
    document.body.appendChild(button);
    return button;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  function interimResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = false;
    return alternatives;
  }

  describe('near misses', () => {
    const HINT = 'Use the polite form.';

    // A cloze card with BunPro's React state behind the metadata element.
    function addNearMissCard() {
      const meta = addMetadata({
        'data-meta-input-mode': 'manual',
        'data-meta-question-mode': 'cloze',
        'data-meta-answers-array': JSON.stringify(['たべます']),
      });
      const currQ = {
        alternateAnswers: ['たべます'],
        question: { dataType: 'study_question', sentence: { alternate_answers: { たべる: HINT } } },
      };
      meta.__reactFiber$abc = { memoizedProps: { value: { currQ } } };
      const input = document.createElement('input');
      input.id = 'js-manual-input';
      document.body.appendChild(input);
      const submit = document.createElement('button');
      submit.className = 'InputManual__button';
      document.body.appendChild(submit);
      const sent = [];
      submit.addEventListener('click', () => sent.push(input.value));
      return sent;
    }

    async function start(settings) {
      stampConfig({ hasApiToken: true, settings });
      await importApp();
      return MockSpeechRecognition.instances[0];
    }

    const say = (native, text) => native.onresult({ resultIndex: 0, results: [finalResult(text)] });
    const bubble = () => document.getElementById('kikoe-transcript-container').textContent;

    test('sends the near miss, shows its hint and leaves the card open', async () => {
      const sent = addNearMissCard();
      const native = await start({ transcript: true, ippatsu_reading: true });

      say(native, 'たべる');
      expect(sent).toEqual(['たべる']);
      expect(bubble()).toContain(HINT);

      say(native, 'たべます');
      expect(sent).toEqual(['たべる', 'たべます']);
    });

    test('does not send a miss that BunPro would grade', async () => {
      const sent = addNearMissCard();
      const native = await start({ transcript: true });

      say(native, 'のみます');
      expect(sent).toEqual([]);
      expect(bubble()).not.toContain(HINT);
    });
  });

  test('a reveal card shows the Listening indicator, not unsupported', async () => {
    addMetadata();
    addButton('Show Answer');
    stampConfig({ hasApiToken: true });
    await importApp();

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Listening');
  });

  test.each([
    ['Reveal.'],
    ['show answer'],
    ['見せて。'],
  ])('saying "%s" while the answer is hidden clicks the reveal button', async (transcript) => {
    addMetadata();
    const revealButton = addButton('Show Answer');
    const clickSpy = vi.spyOn(revealButton, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult(transcript)] });

    expect(clickSpy).toHaveBeenCalled();
  });

  test.each([
    ['Good.', 'good'],
    ['known', 'good'],
    ['わかった。', 'good'],
    ['Bad.', 'bad'],
    ['again', 'bad'],
    ['わからない', 'bad'],
  ])('saying "%s" once revealed grades %s', async (transcript, grade) => {
    addMetadata({ 'data-meta-is-post-attempt': 'true' });
    const goodButton = addButton('Good');
    const badButton = addButton('Bad');
    const goodSpy = vi.spyOn(goodButton, 'click');
    const badSpy = vi.spyOn(badButton, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult(transcript)] });

    expect((grade === 'good' ? goodSpy : badSpy)).toHaveBeenCalled();
    expect((grade === 'good' ? badSpy : goodSpy)).not.toHaveBeenCalled();
  });

  test('grade words are ignored while the answer is still hidden', async () => {
    addMetadata();
    const revealButton = addButton('Show Answer');
    const clickSpy = vi.spyOn(revealButton, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('good')] });

    expect(clickSpy).not.toHaveBeenCalled();
    const container = document.getElementById('kikoe-transcript-container');
    expect(container.textContent).toContain('say "reveal"');
  });

  test('an unmatched word once revealed hints at the grade commands', async () => {
    addMetadata({ 'data-meta-is-post-attempt': 'true' });
    addButton('Good');
    addButton('Bad');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('banana')] });

    const container = document.getElementById('kikoe-transcript-container');
    expect(container.textContent).toContain('say "good" or "bad"');
  });

  test('shared commands like "pause" still work on reveal cards', async () => {
    addMetadata();
    addButton('Show Answer');
    stampConfig({ hasApiToken: true });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('pause')] });

    const label = document.getElementById('kikoe-idle-label');
    expect(label.textContent).toBe('Muted');
  });

  // Regression test for https://github.com/mattpatterson94/kikoe/issues/79:
  // the touch-blur-grace fix lives in shared page-activity handling with no
  // site branching, but it had only been exercised against WaniKani's DOM.
  // Confirm dismissing the on-screen keyboard on BunPro doesn't pause either.
  test('a quick keyboard-dismiss blur/focus on a touch-primary device does not pause recognition', async () => {
    addMetadata();
    addButton('Show Answer');
    stampConfig({ hasApiToken: true });
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    const stopsBefore = native.nativeStop.mock.calls.length;

    vi.useFakeTimers();
    try {
      document.hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      document.hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(1000);

      const label = document.getElementById('kikoe-idle-label');
      expect(label.textContent).toBe('Listening');
      expect(native.nativeStop.mock.calls.length).toBe(stopsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  test('manual-input cards still go through the checkAnswer path', async () => {
    addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['おとこ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('おとこ')] });

    expect(input.value).toBe('おとこ');
    expect(submitSpy).toHaveBeenCalled();
  });

  test('routes a command normally when it arrives during a card transition', async () => {
    const meta = addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['おとこ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    stampConfig({ hasApiToken: true });
    await importApp();

    // The new card is visible, but the watcher has not run yet. Transition
    // speech must re-enter normal command routing after the context refresh.
    meta.setAttribute('data-meta-info', JSON.stringify({ id: 807, type: 'grammar' }));
    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('pause')] });

    expect(document.getElementById('kikoe-idle-label').textContent).toBe('Muted');
    expect(input.value).toBe('');
  });

  test('a late final for an interim-submitted answer does not show a mismatch on the next card', async () => {
    const meta = addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['おとこ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('おとこ')] });
      vi.advanceTimersByTime(900);
      expect(input.value).toBe('おとこ');

      meta.setAttribute('data-meta-is-post-attempt', 'true');
      meta.setAttribute('data-meta-total-submissions-count', '1');
      await Promise.resolve();
      vi.advanceTimersByTime(60);

      meta.setAttribute('data-meta-is-post-attempt', 'false');
      meta.setAttribute('data-meta-info', JSON.stringify({ id: 807, type: 'grammar' }));
      meta.setAttribute('data-meta-answers-array', JSON.stringify(['おんな']));
      await Promise.resolve();
      vi.advanceTimersByTime(60);

      native.onresult({ resultIndex: 0, results: [finalResult('おとこ')] });
      expect(document.getElementById('kikoe-transcript-container').textContent).not.toContain('no match');

      native.onresult({ resultIndex: 0, results: [finalResult('おんな')] });
      expect(input.value).toBe('おんな');
    } finally {
      vi.useRealTimers();
    }
  });

  test('the next card can submit the same answer as an interim-submitted answer', async () => {
    const meta = addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['おとこ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('おとこ')] });
      vi.advanceTimersByTime(900);
      expect(submitSpy).toHaveBeenCalledTimes(1);

      meta.setAttribute('data-meta-is-post-attempt', 'true');
      meta.setAttribute('data-meta-total-submissions-count', '1');
      await Promise.resolve();
      vi.advanceTimersByTime(60);

      meta.setAttribute('data-meta-is-post-attempt', 'false');
      meta.setAttribute('data-meta-info', JSON.stringify({ id: 807, type: 'grammar' }));
      await Promise.resolve();
      vi.advanceTimersByTime(60);

      input.value = '';
      native.onresult({
        resultIndex: 1,
        results: [finalResult('おとこ'), interimResult('おとこ')],
      });
      native.onresult({
        resultIndex: 1,
        results: [finalResult('おとこ'), finalResult('おとこ')],
      });

      expect(input.value).toBe('おとこ');
      expect(submitSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // The interim carries one guess, written as heard: わ, never は. Without the
  // particle pronunciation this waited out the engine's finalization instead.
  test('a particle cloze submits from an interim heard as its pronunciation', async () => {
    addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['は']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('わ')] });
      vi.advanceTimersByTime(900);
      expect(input.value).toBe('は');
      expect(submitSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // iOS SpeechTranscriber's English finals lose the word ("Incorrect." then a
  // final of "to.."); the engine appends the live text as the last
  // alternative, and the command must still be found there.
  test('"incorrect" behind a garbled first alternative marks a translate card wrong', async () => {
    addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'translate',
      'data-meta-answers-array': JSON.stringify(['to eat']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [interimResult('Incorrect.')] });
    native.onresult({ resultIndex: 0, results: [finalResult('to..', 'to.', 'Incorrect.')] });

    expect(input.value).toBe('aaa');
    expect(submitSpy).toHaveBeenCalledTimes(1);
  });

  test('a hiragana transcript submits BunPro\'s canonical katakana answer', async () => {
    addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['カタカナ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('かたかな')] });

    expect(input.value).toBe('カタカナ');
    expect(submitSpy).toHaveBeenCalled();
  });

  test('a saved correction submits BunPro\'s canonical katakana answer', async () => {
    addMetadata({
      'data-meta-input-mode': 'manual',
      'data-meta-question-mode': 'cloze',
      'data-meta-answers-array': JSON.stringify(['カタカナ']),
    });
    const input = document.createElement('input');
    input.id = 'js-manual-input';
    document.body.appendChild(input);
    const submit = document.createElement('button');
    submit.className = 'InputManual__button';
    document.body.appendChild(submit);
    const submitSpy = vi.spyOn(submit, 'click');
    stampConfig({
      hasApiToken: true,
      settings: { customCorrections: [{ heard: 'car talker', intended: 'カタカナ' }] },
    });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('car talker')] });

    expect(input.value).toBe('カタカナ');
    expect(submitSpy).toHaveBeenCalled();
  });
});

describe('startListener fuzzy meaning matching (WaniKani)', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  function setReviewCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">下</div>
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">Meaning</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  test('a near-miss meaning (edit distance within WaniKani tolerance) still submits the canonical meaning', async () => {
    setReviewCardDOM();
    stampConfig({ hasApiToken: true });
    const subjectRequest = interceptSubjectRequest();

    await importApp();
    await subjectRequest.ready;
    subjectRequest.respond([{
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning: 'Below', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);

    const userResponse = document.getElementById('user-response');
    await vi.waitFor(() => {
      if (!document.getElementById('kikoe-idle-label')?.textContent) throw new Error('not ready yet');
    });

    // "belou" is one substitution away from "below" — within the 5-char
    // tolerance (1) WaniKani's own fuzzy check allows.
    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('belou')] });

    await vi.waitFor(() => {
      if (userResponse.value !== 'below') throw new Error('not submitted yet');
    });
    expect(userResponse.value).toBe('below');
  });
});

describe('startListener transcript failure reason hints', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 5;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  function setReadingCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">寒い</div>
      <span class="quiz-input__question-category">Vocabulary</span>
      <span class="quiz-input__question-type">Reading</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  function interimResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = false;
    return alternatives;
  }

  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  async function loadReadingSubjects() {
    setReadingCardDOM();
    stampConfig({ hasApiToken: true });
    const subjectRequest = interceptSubjectRequest();
    await importApp();
    await subjectRequest.ready;
    subjectRequest.respond([{
      id: 1, object: 'vocabulary',
      data: {
        slug: '寒い', characters: '寒い',
        readings: [{ reading: 'さむい', accepted_answer: true }],
        meanings: [{ meaning: 'Cold Hearted', accepted_answer: true }],
        auxiliary_meanings: [],
      },
    }]);
    await vi.waitFor(() => {
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('subjects not loaded yet');
      }
    });
    return MockSpeechRecognition.instances[0];
  }

  test('speaking the meaning on a reading question shows a wrong-type hint', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('Cold Hearted')] });

    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (!container.textContent.includes('reading')) throw new Error('hint not shown yet');
    });
    expect(container.textContent).toContain('say the reading, not the meaning');
  });

  test('an unrecognisable answer shows a plain no-match hint', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (!container.textContent.includes('no match')) throw new Error('hint not shown yet');
    });
    expect(container.textContent).toContain('no match');
    expect(container.querySelector('.kikoe-chip-clickable')).not.toBeNull();
    expect(container.querySelector('[aria-label*="さむい"]')).not.toBeNull();
  });

  test('a successful romaji reading displays only the canonical Japanese answer', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('samui')] });

    const input = document.getElementById('user-response');
    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (input.value !== 'さむい') throw new Error('answer not submitted yet');
    });
    expect(container.textContent).toContain('さむい');
    expect(container.textContent).not.toContain('samui');
  });

  test('speech after a correct answer does not replace it in the bubble', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });
    native.onresult({ resultIndex: 0, results: [interimResult('あつい')] });
    native.onresult({ resultIndex: 0, results: [finalResult('あつい')] });

    const container = document.getElementById('kikoe-transcript-container');
    expect(container.textContent).toContain('さむい');
    expect(container.textContent).not.toContain('あつい');
  });

  test('confirming a correction shows the intended answer in the bubble', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    const container = document.getElementById('kikoe-transcript-container');
    container.querySelector('.kikoe-chip-clickable').click();

    expect(container.textContent).toContain('さむい');
    expect(container.textContent).not.toContain('gibberish');
  });

  test('a Japanese interim on a reading card shows while the user is still speaking', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [interimResult('さ')] });

    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (!container.textContent.includes('さ')) throw new Error('interim not shown yet');
    });
  });

  test('a romaji interim on a reading card stays hidden', async () => {
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [interimResult('sam')] });
    await new Promise(r => setTimeout(r, 50));

    const container = document.getElementById('kikoe-transcript-container');
    expect(container?.textContent ?? '').not.toContain('sam');
  });

  test('confirming a no-match correction submits the intended answer', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const native = await loadReadingSubjects();
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (!container.querySelector('.kikoe-chip-clickable')) throw new Error('correction bubble not shown yet');
    });
    container.querySelector('.kikoe-chip-clickable').click();

    expect(document.getElementById('user-response').value).toBe('さむい');
  });

  test('the most informative reason wins across alternatives (wrong-type over no-match)', async () => {
    const native = await loadReadingSubjects();
    // First alternative is unrecognisable gibberish (no-match); the second
    // is the meaning, not the reading (wrong-type) — the more actionable
    // hint should surface even though it came from a lower-ranked alternative.
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish nonsense', 'Cold Hearted')] });

    const container = document.getElementById('kikoe-transcript-container');
    await vi.waitFor(() => {
      if (!container.textContent.includes('reading')) throw new Error('hint not shown yet');
    });
    expect(container.textContent).toContain('say the reading, not the meaning');
    // The heard text shown should still be the top alternative, not the one
    // that supplied the reason.
    expect(container.textContent).toContain('gibberish nonsense');
  });
});

describe('startListener ippatsu mode (one-shot auto-submit on a miss)', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 5;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
  });

  function setCardDOM(type) {
    document.body.innerHTML += `
      <div class="character-header__characters">寒い</div>
      <span class="quiz-input__question-category">Vocabulary</span>
      <span class="quiz-input__question-type">${type}</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  function interimResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = false;
    return alternatives;
  }

  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  const subject = {
    id: 1, object: 'vocabulary',
    data: {
      slug: '寒い', characters: '寒い',
      readings: [{ reading: 'さむい', accepted_answer: true }],
      meanings: [{ meaning: 'Cold Hearted', accepted_answer: true }],
      auxiliary_meanings: [],
    },
  };

  // Starts the listener on a card of the given question type with the given
  // settings and waits until the subject data has been loaded, so utterances
  // fired afterwards hit the normal (non-pending) check path.
  async function loadCard(type, settings, subjects = [subject]) {
    setCardDOM(type);
    stampConfig({ hasApiToken: true, settings });
    const subjectRequest = interceptSubjectRequest();
    await importApp();
    await subjectRequest.ready;
    subjectRequest.respond(subjects);
    await vi.waitFor(() => {
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('subjects not loaded yet');
      }
    });
    return MockSpeechRecognition.instances[0];
  }

  test('a genuine miss on a reading question auto-submits as wrong', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    // markWrong submits the guaranteed-wrong Japanese placeholder.
    expect(document.getElementById('user-response').value).toBe('あああ');
  });

  test('a genuine miss on a meaning question auto-submits as wrong', async () => {
    const native = await loadCard('Meaning', { ippatsu_meaning: true });
    native.onresult({ resultIndex: 0, results: [finalResult('warm hearted')] });

    expect(document.getElementById('user-response').value).toBe('aaa');
  });

  test('a miss is ignored as before when ippatsu is off', async () => {
    const native = await loadCard('Reading', {});
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    expect(document.getElementById('user-response').value).toBe('');
  });

  test('the meaning toggle does not affect reading questions', async () => {
    const native = await loadCard('Reading', { ippatsu_meaning: true });
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });

    expect(document.getElementById('user-response').value).toBe('');
  });

  test('a wrong-type utterance (recognizer glitch) does not burn the shot', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    // The meaning spoken on a reading question — a hint, not a miss.
    native.onresult({ resultIndex: 0, results: [finalResult('Cold Hearted')] });
    expect(document.getElementById('user-response').value).toBe('');

    // The retry can still succeed.
    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });
    expect(document.getElementById('user-response').value).toBe('さむい');
  });

  test('a correct answer still submits normally with ippatsu on', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });

    expect(document.getElementById('user-response').value).toBe('さむい');
  });

  test('a matched reading interim submits if no final result arrives', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });

      expect(document.getElementById('user-response').value).toBe('');
      vi.advanceTimersByTime(899);
      expect(document.getElementById('user-response').value).toBe('');

      vi.advanceTimersByTime(1);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  // Waiting for the final result is the bulk of the delay between speaking and
  // the card advancing, and meaning questions used to sit through all of it
  // even when the interim already matched an accepted answer.
  test('a matched meaning interim submits if no final result arrives', async () => {
    const native = await loadCard('Meaning', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('Cold Hearted')] });

      expect(document.getElementById('user-response').value).toBe('');

      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('cold hearted');
    } finally {
      vi.useRealTimers();
    }
  });

  // The engine re-sending an in-progress result without revising it means the
  // user has stopped talking, so there is nothing left for the wait to protect
  // against.
  test('a matched interim repeated unchanged submits ahead of the backstop', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      expect(document.getElementById('user-response').value).toBe('');

      // Held still past the settle floor, but well short of the 900ms backstop.
      vi.advanceTimersByTime(400);
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });

      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  // The engine re-emits on audio activity, not only when it revises the
  // transcript, so an unchanged interim arriving straight away is what a pause
  // in the middle of an utterance looks like — cutting in there would push the
  // rest of the phrase onto the next card.
  test('an unchanged interim during a mid-phrase pause does not submit early', async () => {
    // Strict mode would call the match off once the phrase grows (below).
    const native = await loadCard('Reading', { strict_kanji_readings: false });
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      vi.advanceTimersByTime(150);
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });

      expect(document.getElementById('user-response').value).toBe('');

      // The user carries on: still nothing early, but the trailing words
      // don't retract the match either — the backstop submits it.
      native.onresult({ resultIndex: 0, results: [interimResult('さむいですね')] });
      vi.advanceTimersByTime(649);
      expect(document.getElementById('user-response').value).toBe('');
      vi.advanceTimersByTime(101);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  // An unchanged re-emission is not new speech, so it must not push the
  // backstop out — otherwise a steady stream of them defers the submit forever.
  test('unchanged interims do not postpone the backstop', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      // Repeats inside the settle floor: too early to submit, but they must
      // not reset the deadline either.
      vi.advanceTimersByTime(100);
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      vi.advanceTimersByTime(100);
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      expect(document.getElementById('user-response').value).toBe('');

      // 900ms after the first match, not after the last repeat.
      vi.advanceTimersByTime(700);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  // Trailing words or room noise folded into the same utterance used to
  // cancel the pending submit, and the final then missed — or, with ippatsu,
  // marked a correctly answered card wrong.
  test('a match followed by junk interims and a junk final still submits the match', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true, strict_kanji_readings: false });
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      native.onresult({ resultIndex: 0, results: [interimResult('さむいかな')] });
      native.onresult({ resultIndex: 0, results: [interimResult('さむいかなあ')] });
      expect(document.getElementById('user-response').value).toBe('');

      native.onresult({ resultIndex: 0, results: [finalResult('さむいかなあ')] });
      expect(document.getElementById('user-response').value).toBe('さむい');

      // And nothing fires again when the backstop would have.
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a match followed by a junk interim submits at the backstop without a final', async () => {
    const native = await loadCard('Meaning', { strict_kanji_readings: false });
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('Cold Hearted')] });
      native.onresult({ resultIndex: 0, results: [interimResult('Cold Hearted the')] });
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('cold hearted');
    } finally {
      vi.useRealTimers();
    }
  });

  // Strict mode: saying more than the answer (さむいかな) is a different
  // answer, so the early match is called off and the whole utterance graded.
  test('strict mode: an interim that grows past the match cancels the early submit', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      native.onresult({ resultIndex: 0, results: [interimResult('さむいかな')] });
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('');

      native.onresult({ resultIndex: 0, results: [finalResult('さむいかな')] });
      // Graded as a miss (ippatsu marks it wrong) rather than as さむい.
      expect(document.getElementById('user-response').value).not.toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  test('strict mode: a final longer than the matched interim is graded on its own', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      native.onresult({ resultIndex: 0, results: [finalResult('さむいかな')] });
      expect(document.getElementById('user-response').value).toBe('');
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  test('strict mode: a lower-ranked alternative cannot pass when the top one is longer', async () => {
    const native = await loadCard('Reading', {});
    native.onresult({ resultIndex: 0, results: [finalResult('さむいかな', 'さむい')] });
    expect(document.getElementById('user-response').value).toBe('');
  });

  // A lone short answer often isn't recognized until something follows it,
  // so saying it twice is how it gets heard; that is not "more".
  test('strict mode: repeating the answer still counts as the answer', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      native.onresult({ resultIndex: 0, results: [interimResult('さむいさむい')] });
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  test('strict mode: trailing words on a meaning cancel the early submit', async () => {
    const native = await loadCard('Meaning', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('Cold')] });
      native.onresult({ resultIndex: 0, results: [interimResult('Cold Hearted')] });
      native.onresult({ resultIndex: 0, results: [interimResult('Cold Hearted ness')] });
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a command in the final still outranks a pending matched interim', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      native.onresult({ resultIndex: 0, results: [finalResult('mistake')] });
      // 'mistake' marks the card wrong instead of submitting the match.
      expect(document.getElementById('user-response').value).toBe('あああ');
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('あああ');
    } finally {
      vi.useRealTimers();
    }
  });

  test('an interim that is still being revised does not submit early', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      // A different transcript for the same result — the user is still speaking.
      native.onresult({ resultIndex: 0, results: [interimResult('さむいです')] });

      expect(document.getElementById('user-response').value).toBe('');
      // Run the backstop out here so it can't fire into a later test's DOM.
      vi.advanceTimersByTime(900);
    } finally {
      vi.useRealTimers();
    }
  });

  // Voice commands outrank answers, and several command words are themselves
  // accepted meanings. The interim shortcut checks answers before the final
  // path gets to match commands, so it has to stay out of the way here.
  test('a command word that is also an accepted meaning still runs the command', async () => {
    const mistake = {
      ...subject,
      data: { ...subject.data, meanings: [{ meaning: 'Mistake', accepted_answer: true }] },
    };
    const native = await loadCard('Meaning', {}, [mistake]);
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('mistake')] });
      vi.advanceTimersByTime(900);

      // Not submitted as an answer by the interim shortcut.
      expect(document.getElementById('user-response').value).toBe('');
    } finally {
      vi.useRealTimers();
    }

    // The final routes it to 'wrong', which submits the placeholder instead.
    native.onresult({ resultIndex: 0, results: [finalResult('mistake')] });
    expect(document.getElementById('user-response').value).toBe('aaa');
  });

  // The Japanese recognizer transcribes the English "incorrect", "wrong" and
  // "mistake" as katakana, so they must still mark a reading card wrong.
  test.each(['インコレクト', 'インコレクト。', 'いんこれくと', 'ロング', 'ミステイク', 'ミステーク'])(
    '"%s" on a reading question marks the card wrong',
    async (transcript) => {
      const native = await loadCard('Reading', {});
      native.onresult({ resultIndex: 0, results: [finalResult(transcript)] });
      expect(document.getElementById('user-response').value).toBe('あああ');
    },
  );

  // Once WaniKani grades a card, its submit button means "next": an answer
  // heard while the user reads the item info must not press it.
  async function gradeCard(correct) {
    const container = document.createElement('div');
    container.className = 'quiz-input__input-container';
    document.body.appendChild(container);
    await Promise.resolve();
    container.setAttribute('correct', String(correct));
    await Promise.resolve();
  }

  test('speech after a card is graded wrong is not submitted as an answer', async () => {
    const native = await loadCard('Reading', {});
    const next = document.querySelector('.quiz-input__submit-button');
    const clicks = vi.fn();
    next.addEventListener('click', clicks);
    await gradeCard(false);

    native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });

    expect(document.getElementById('user-response').value).toBe('');
    expect(clicks).not.toHaveBeenCalled();
  });

  test('"wrong" on a graded card does not skip ahead', async () => {
    const native = await loadCard('Meaning', {});
    const clicks = vi.fn();
    document.querySelector('.quiz-input__submit-button').addEventListener('click', clicks);
    await gradeCard(false);

    native.onresult({ resultIndex: 0, results: [finalResult('wrong')] });

    expect(clicks).not.toHaveBeenCalled();
  });

  test('"next" still advances a graded card', async () => {
    const native = await loadCard('Meaning', {});
    const clicks = vi.fn();
    document.querySelector('.quiz-input__submit-button').addEventListener('click', clicks);
    await gradeCard(false);

    native.onresult({ resultIndex: 0, results: [finalResult('next')] });

    expect(clicks).toHaveBeenCalledTimes(1);
  });

  test('muting cancels a matched interim instead of submitting it once muted', async () => {
    const native = await loadCard('Reading', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('さむい')] });
      document.getElementById('kikoe-idle').click();

      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('');
      expect(document.getElementById('kikoe-idle-label').textContent).toBe('Muted');
    } finally {
      vi.useRealTimers();
    }
  });

  // Fuzzy matching is disabled for interims: a partial utterance can land
  // within WaniKani's edit-distance tolerance while the user is mid-word.
  test('a meaning interim that only matches fuzzily waits for the final', async () => {
    const native = await loadCard('Meaning', {});
    vi.useFakeTimers();
    try {
      native.onresult({ resultIndex: 0, results: [interimResult('cold harted')] });
      vi.advanceTimersByTime(900);

      expect(document.getElementById('user-response').value).toBe('');
    } finally {
      vi.useRealTimers();
    }

    // The final still submits it via the normal fuzzy-matching path.
    native.onresult({ resultIndex: 0, results: [finalResult('cold harted')] });
    expect(document.getElementById('user-response').value).toBe('cold hearted');
  });

  test('a failed submit does not block the next valid utterance', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    document.querySelector('.quiz-input__submit-button').remove();

    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });
    expect(document.getElementById('user-response').value).toBe('さむい');

    const retryButton = document.createElement('button');
    retryButton.className = 'quiz-input__submit-button';
    const clickSpy = vi.spyOn(retryButton, 'click');
    document.body.append(retryButton);
    document.getElementById('user-response').value = '';

    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });

    expect(document.getElementById('user-response').value).toBe('さむい');
    expect(clickSpy).toHaveBeenCalled();
  });

  test('speech after an auto-submitted miss is ignored until the card changes', async () => {
    const native = await loadCard('Reading', { ippatsu_reading: true });
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });
    expect(document.getElementById('user-response').value).toBe('あああ');

    // Even the correct reading must not overwrite the submitted miss.
    native.onresult({ resultIndex: 0, results: [finalResult('さむい')] });
    expect(document.getElementById('user-response').value).toBe('あああ');
  });

  test('a miss spoken before subjects arrive auto-submits once they load', async () => {
    setCardDOM('Reading');
    stampConfig({ hasApiToken: true, settings: { ippatsu_reading: true } });
    const subjectRequest = interceptSubjectRequest();
    await importApp();
    await subjectRequest.ready;

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('gibberish')] });
    // Subjects haven't arrived — the shot isn't burned yet.
    expect(document.getElementById('user-response').value).toBe('');

    subjectRequest.respond([subject]);
    await vi.waitFor(() => {
      if (document.getElementById('user-response').value !== 'あああ') {
        throw new Error('miss not auto-submitted yet');
      }
    });
  });
});

describe('startListener on the native host (iOS app)', () => {
  // The host exposes its recognizer as the kikoeSpeech message handler and
  // reports transcripts back as kikoe:nativeSpeech events.
  let posted;

  beforeEach(() => {
    posted = [];
    vi.stubGlobal('webkit', {
      messageHandlers: { kikoeSpeech: { postMessage: vi.fn(m => posted.push(m)) } },
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  function speak(transcripts, isFinal, resultId = 'legacy:1') {
    document.dispatchEvent(new CustomEvent('kikoe:nativeSpeech', {
      detail: { type: 'result', transcripts, isFinal, resultId },
    }));
  }

  const subject = {
    id: 1, object: 'vocabulary',
    data: {
      slug: '寒い', characters: '寒い',
      readings: [{ reading: 'さむい', accepted_answer: true }],
      meanings: [{ meaning: 'Cold Hearted', accepted_answer: true }],
      auxiliary_meanings: [],
    },
  };

  async function loadCard(type, settings = {}) {
    document.body.innerHTML += `
      <div class="character-header__characters">寒い</div>
      <span class="quiz-input__question-category">Vocabulary</span>
      <span class="quiz-input__question-type">${type}</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
    stampConfig({ hasApiToken: true, settings });
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects: [subject], error: null },
        }));
        resolve();
      });
    });
    await importApp();
    await ready;
    await vi.waitFor(() => {
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('subjects not loaded yet');
      }
    });
  }

  test('a matched interim submits immediately and ends the utterance', async () => {
    await loadCard('Reading', { ippatsu_reading: true, strict_kanji_readings: false });
    expect(posted.some(m => m.type === 'start')).toBe(true);
    posted.length = 0;

    speak(['さむい'], false);

    // No settle floor or backstop wait.
    expect(document.getElementById('user-response').value).toBe('さむい');
    // The host is told to drop the rest of the utterance, so trailing speech
    // can't reach the next card.
    expect(posted).toContainEqual({ type: 'reset' });

    // A trailing junk final for the same utterance changes nothing.
    speak(['さむいかなあ'], true);
    expect(document.getElementById('user-response').value).toBe('さむい');
  });

  // Strict mode trades a short wait for the chance to see more syllables.
  test('strict mode: a matched interim waits the settle floor', async () => {
    await loadCard('Reading');
    vi.useFakeTimers();
    try {
      speak(['さむい'], false);
      expect(document.getElementById('user-response').value).toBe('');
      vi.advanceTimersByTime(400);
      expect(document.getElementById('user-response').value).toBe('さむい');
    } finally {
      vi.useRealTimers();
    }
  });

  test('strict mode: more syllables within the settle floor call the match off', async () => {
    await loadCard('Reading');
    vi.useFakeTimers();
    try {
      speak(['さむい'], false);
      vi.advanceTimersByTime(200);
      speak(['さむいかな'], false);
      vi.advanceTimersByTime(900);
      expect(document.getElementById('user-response').value).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a junk final with no match does not end the utterance early', async () => {
    await loadCard('Reading');
    posted.length = 0;

    speak(['ぎぶりっしゅ'], true);

    expect(document.getElementById('user-response').value).toBe('');
    expect(posted).not.toContainEqual({ type: 'reset' });
  });
});

describe('startListener help panel', () => {
  // Same MockSpeechRecognition shape as above — kept local to this describe
  // block so its instance list doesn't leak between describes.
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 5;
      this.lang = '';
      this.nativeStart = vi.fn();
      this.nativeStop = vi.fn();
      this.start = this.nativeStart;
      this.stop = this.nativeStop;
      MockSpeechRecognition.instances.push(this);
    }
  }
  MockSpeechRecognition.instances = [];

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
    // Pin the tab as focused so pause/resume reflects the help panel, not
    // jsdom's default blurred state (see the mute/pause describe above).
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  function setMeaningCardDOM() {
    document.body.innerHTML += `
      <div class="character-header__characters">下</div>
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">Meaning</span>
      <input id="user-response" type="text" />
      <button class="quiz-input__submit-button">Next</button>
    `;
  }

  function finalResult(...transcripts) {
    const alternatives = transcripts.map(t => ({ transcript: t }));
    alternatives.isFinal = true;
    return alternatives;
  }

  function interceptSubjectRequest() {
    let respond;
    const ready = new Promise((resolve) => {
      document.addEventListener('kikoe:subjectRequest', function handler(e) {
        document.removeEventListener('kikoe:subjectRequest', handler);
        const { prompt, category } = e.detail;
        respond = (subjects) => document.dispatchEvent(new CustomEvent('kikoe:subjectData', {
          detail: { prompt, category, subjects, error: null },
        }));
        resolve();
      });
    });
    return { ready, respond: (subjects) => respond(subjects) };
  }

  function kanjiSubject(meaning) {
    return {
      id: 1, object: 'kanji',
      data: {
        slug: '下', characters: '下',
        meanings: [{ meaning, accepted_answer: true }],
        auxiliary_meanings: [],
      },
    };
  }

  // Starts the listener on a meaning card and waits for subjects, so
  // utterances afterwards hit the normal (non-pending) check path.
  async function loadMeaningCard(meaning, settings = {}) {
    setMeaningCardDOM();
    stampConfig({ hasApiToken: true, settings });
    const subjectRequest = interceptSubjectRequest();
    await importApp();
    await subjectRequest.ready;
    subjectRequest.respond([kanjiSubject(meaning)]);
    await vi.waitFor(() => {
      if (document.getElementById('kikoe-idle-label')?.textContent !== 'Listening') {
        throw new Error('subjects not loaded yet');
      }
    });
    return MockSpeechRecognition.instances[0];
  }

  test('saying "help" opens the panel and pauses recognition', async () => {
    const native = await loadMeaningCard('Below');

    const stopsBefore = native.nativeStop.mock.calls.length;
    native.onresult({ resultIndex: 0, results: [finalResult('Help.')] });

    expect(document.getElementById('kikoe-help-panel')).not.toBeNull();
    expect(document.getElementById('kikoe-idle-label').textContent).toBe('Paused');
    expect(native.nativeStop.mock.calls.length).toBeGreaterThan(stopsBefore);
  });

  test('on a card whose accepted meaning is "help", saying it submits the answer instead of opening the panel', async () => {
    const native = await loadMeaningCard('Help');

    native.onresult({ resultIndex: 0, results: [finalResult('help')] });

    expect(document.getElementById('user-response').value).toBe('help');
    expect(document.getElementById('kikoe-help-panel')).toBeNull();
  });

  test('saying "help" with ippatsu on opens the panel without burning the shot', async () => {
    const native = await loadMeaningCard('Below', { ippatsu_meaning: true });

    native.onresult({ resultIndex: 0, results: [finalResult('help')] });

    expect(document.getElementById('kikoe-help-panel')).not.toBeNull();
    // No wrong-answer placeholder was submitted.
    expect(document.getElementById('user-response').value).toBe('');
  });

  test('Escape closes the panel and resumes recognition', async () => {
    const native = await loadMeaningCard('Below');
    native.onresult({ resultIndex: 0, results: [finalResult('help')] });
    expect(document.getElementById('kikoe-help-panel')).not.toBeNull();

    const startsBefore = native.nativeStart.mock.calls.length;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.getElementById('kikoe-help-panel')).toBeNull();
    expect(document.getElementById('kikoe-idle-label').textContent).toBe('Listening');
    expect(native.nativeStart.mock.calls.length).toBeGreaterThan(startsBefore);
  });

  test('closing the panel does not clobber an explicit user mute', async () => {
    const native = await loadMeaningCard('Below');
    native.onresult({ resultIndex: 0, results: [finalResult('pause')] });
    expect(document.getElementById('kikoe-idle-label').textContent).toBe('Muted');

    // Open via the chip (voice is muted), then close again.
    document.getElementById('kikoe-help-chip').click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.getElementById('kikoe-idle-label').textContent).toBe('Muted');
  });

  test('clicking the ? chip toggles the panel open and closed', async () => {
    await loadMeaningCard('Below');

    const chip = document.getElementById('kikoe-help-chip');
    expect(chip).not.toBeNull();
    chip.click();
    expect(document.getElementById('kikoe-help-panel')).not.toBeNull();
    chip.click();
    expect(document.getElementById('kikoe-help-panel')).toBeNull();
  });

  test('the chip is not created when show_help_button is off, but saying "help" still works', async () => {
    const native = await loadMeaningCard('Below', { show_help_button: false, help_hint_shown: true });

    expect(document.getElementById('kikoe-help-chip')).toBeNull();
    native.onresult({ resultIndex: 0, results: [finalResult('help')] });
    expect(document.getElementById('kikoe-help-panel')).not.toBeNull();
  });

  test('saying "help" on a BunPro reveal card opens the panel', async () => {
    vi.stubGlobal('location', {
      hostname: 'bunpro.jp',
      href: 'https://bunpro.jp/study',
      pathname: '/study',
      hash: '',
    });
    const el = document.createElement('div');
    el.id = 'quiz-metadata-element';
    el.setAttribute('data-meta-loc', 'review');
    el.setAttribute('data-meta-is-correct', 'false');
    el.setAttribute('data-meta-is-post-attempt', 'false');
    el.setAttribute('data-meta-info', JSON.stringify({ id: 806, type: 'grammar' }));
    el.setAttribute('data-meta-input-mode', 'flashcard');
    el.setAttribute('data-meta-question-mode', 'flashcard');
    document.body.appendChild(el);
    stampConfig({ hasApiToken: true });
    await importApp();

    const native = MockSpeechRecognition.instances[0];
    native.onresult({ resultIndex: 0, results: [finalResult('help')] });

    const panel = document.getElementById('kikoe-help-panel');
    expect(panel).not.toBeNull();
    // Context-aware: the reveal command is listed on a hidden-answer card.
    expect(panel.textContent).toContain('Show the answer');
  });

  test('the first session shows the one-time hint and reports it as seen', async () => {
    const seen = vi.fn();
    document.addEventListener('kikoe:helpHintSeen', seen);
    setMeaningCardDOM();
    stampConfig({ hasApiToken: true });
    await importApp();
    document.removeEventListener('kikoe:helpHintSeen', seen);

    expect(document.getElementById('kikoe-help-hint')).not.toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  test('no hint once help_hint_shown is set', async () => {
    setMeaningCardDOM();
    stampConfig({ hasApiToken: true, settings: { help_hint_shown: true } });
    await importApp();

    expect(document.getElementById('kikoe-help-hint')).toBeNull();
  });
});

// ── adapter health check ──────────────────────────────────────────────────────

describe('startListener adapter health check', () => {
  class MockSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.lang = '';
      this.start = vi.fn();
      this.stop = vi.fn();
      this.abort = vi.fn();
    }
  }

  // Everything the WaniKani adapter reads to drive a review card.
  function stubReadableCard() {
    document.body.innerHTML = `
      <span class="quiz-input__question-category">Kanji</span>
      <span class="quiz-input__question-type">meaning</span>
      <div class="character-header__characters">下</div>
      <input id="user-response">
    `;
  }

  let errorSpy;

  beforeEach(() => {
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    errorSpy.mockRestore();
  });

  const label = () => document.getElementById('kikoe-idle-label').textContent;

  test('stays listening while the page reads normally', async () => {
    stubReadableCard();
    stampConfig({ hasApiToken: true });
    await importApp();

    vi.advanceTimersByTime(10_000);

    expect(label()).toMatch(/listening/i);
  });

  // The failure this exists for: a rename lands, every read returns null, and
  // the indicator would otherwise go on claiming to listen over nothing.
  test('reports an unreadable page once the grace window elapses', async () => {
    stubReadableCard();
    stampConfig({ hasApiToken: true });
    await importApp();

    document.getElementById('user-response').remove();
    vi.advanceTimersByTime(10_000);

    expect(label()).toMatch(/can't read this page/i);
    expect(document.getElementById('kikoe-idle').classList.contains('kikoe-chip-error')).toBe(true);
  });

  // Card transitions leave the DOM half-built for a moment; that must not
  // flash an error.
  test('tolerates a brief unreadable moment without reporting it', async () => {
    stubReadableCard();
    stampConfig({ hasApiToken: true });
    await importApp();

    const input = document.getElementById('user-response');
    input.remove();
    vi.advanceTimersByTime(1500);
    document.body.appendChild(input);
    vi.advanceTimersByTime(1500);

    expect(label()).toMatch(/listening/i);
  });

  test('clears itself once the page becomes readable again', async () => {
    stubReadableCard();
    stampConfig({ hasApiToken: true });
    await importApp();

    const input = document.getElementById('user-response');
    input.remove();
    vi.advanceTimersByTime(10_000);
    expect(label()).toMatch(/can't read this page/i);

    document.body.appendChild(input);
    vi.advanceTimersByTime(2000);

    expect(label()).toMatch(/listening/i);
  });

  // An explicit mute is the user's own doing and outranks a diagnosis of the
  // page, which they can do nothing about.
  test('an explicit mute outranks the unreadable state', async () => {
    stubReadableCard();
    stampConfig({ hasApiToken: true });
    await importApp();

    document.getElementById('user-response').remove();
    vi.advanceTimersByTime(10_000);
    expect(label()).toMatch(/can't read this page/i);

    document.getElementById('kikoe-idle').click();

    expect(label()).toMatch(/muted/i);
  });
});
