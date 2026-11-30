(() => {
  const examples = [
    ['Learning something new starts with a little curiosity.', '學習新事物，從一點好奇心開始。'],
    ['A function lets us reuse the same piece of code.', '函式讓我們可以重複使用同一段程式碼。'],
    ['Let us break this problem into smaller steps.', '讓我們把這個問題拆成較小的步驟。'],
  ];
  let index = 0;
  let fail = false;
  let settings = { ...UdemyDual.DEFAULT_SETTINGS };
  const changeListeners = [];
  const messageListeners = [];
  const isFixture = UdemyDual.siteFromUrl(location.href) === 'udemy';
  if (!isFixture) {
    const shim = {
      runtime: {
        id: 'local-demo',
        onMessage: { addListener: fn => messageListeners.push(fn), removeListener: () => {} },
        sendMessage: async ({ text }) => {
          await new Promise(resolve => setTimeout(resolve, 250));
          return fail ? { ok: false, error: '示意：翻譯暫時無法連線，保留英文字幕。', code: 'NETWORK' }
            : { ok: true, text: examples.find(([en]) => en === text)?.[1] || '這是本機示意譯文。', cached: false };
        },
      },
      storage: {
        local: { get: async () => ({ settings }), set: async value => {
          const oldValue = settings;
          settings = value.settings;
          changeListeners.forEach(fn => fn({ settings: { oldValue, newValue: settings } }, 'local'));
        } },
        onChanged: { addListener: fn => changeListeners.push(fn), removeListener: () => {} },
      },
    };
    Object.assign(window.chrome ??= {}, shim);
  }
  const cue = document.querySelector('[data-purpose="captions-cue-text"]');
  document.querySelector('#next').onclick = () => { fail = false; cue.textContent = examples[index++ % examples.length][0]; };
  document.querySelector('#clear').onclick = () => { cue.textContent = ''; };
  document.querySelector('#error').onclick = () => { fail = true; cue.textContent = `This sentence cannot be translated right now. ${index++}`; };
  document.querySelector('#toggle').onclick = async () => {
    if (isFixture) return;
    await chrome.storage.local.set({ settings: { ...settings, enabled: !settings.enabled } });
  };
  document.querySelector('#fullscreen').onclick = () => document.querySelector('[data-purpose="video-player"]').requestFullscreen();
  if (!isFixture) document.querySelector('#next').click();
})();
