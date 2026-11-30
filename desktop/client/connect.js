// Connect page: asks for the RonGPT server address and hands it to the main process.
(async () => {
  const params = new URLSearchParams(location.search);
  const s = await window.rongptConnect.strings();
  const $ = (id) => document.getElementById(id);
  document.documentElement.lang = String(params.get('lang') || '').startsWith('en') ? 'en' : 'de';
  $('title').textContent = s.connectTitle;
  $('lead').textContent = s.connectLead;
  $('label').textContent = s.serverAddress;
  $('submit').textContent = s.connect;
  $('url').value = params.get('url') || '';
  $('error').textContent = params.get('msg') || '';

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('submit').disabled = true;
    $('submit').textContent = s.connecting;
    $('error').textContent = '';
    const r = await window.rongptConnect.connect($('url').value);
    if (!r.ok) {
      $('error').textContent = r.error || s.notRonGPT;
      $('submit').disabled = false;
      $('submit').textContent = s.connect;
    }
  });
})();
