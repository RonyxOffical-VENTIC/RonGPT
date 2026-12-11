// Strings for the desktop apps (German default, English when Windows is English).
const DE = {
  connectTitle: 'Mit RonGPT-Server verbinden',
  connectLead: 'Gib die Adresse deines RonGPT-Servers ein. Du findest sie in „Server Activation RonGPT“ oder bei deinem Administrator.',
  serverAddress: 'Serveradresse',
  connect: 'Verbinden',
  connecting: 'Verbinde…',
  unreachable: 'Der Server ist nicht erreichbar: {error}',
  notRonGPT: 'Unter dieser Adresse läuft kein RonGPT-Server.',
  invalidUrl: 'Bitte gib eine gültige Adresse ein, z. B. http://192.168.1.20:3000',
  offlineTitle: 'Keine Verbindung zum Server',
  offlineText: 'RonGPT konnte {url} nicht erreichen. Prüfe, ob der Server läuft und dein Computer im selben Netzwerk ist.',
  retry: 'Erneut versuchen',
  changeServer: 'Server wechseln…',
  updateReadyTitle: 'Update bereit',
  updateReady: 'RonGPT {version} wurde heruntergeladen. Jetzt neu starten und installieren?',
  restartNow: 'Jetzt neu starten',
  later: 'Später',
  file: 'Datei',
  pickFolder: 'Ordner für die KI auswählen',
  folderMissing: 'Dieser Ordner ist auf diesem Computer nicht bekannt. Wähle ihn hier erneut aus.',
  view: 'Ansicht',
  help: 'Hilfe',
  reload: 'Neu laden',
  quit: 'Beenden',
  zoomIn: 'Vergrößern',
  zoomOut: 'Verkleinern',
  resetZoom: 'Originalgröße',
  fullscreen: 'Vollbild',
  checkUpdates: 'Nach Updates suchen',
  noUpdates: 'RonGPT ist auf dem neuesten Stand ({version}).',
  updateError: 'Update-Prüfung fehlgeschlagen: {error}',
  about: 'Über RonGPT',
  aboutText: 'RonGPT {version}\nDeveloped by Ronyx\nPowered by Magic Services',
};

const EN = {
  connectTitle: 'Connect to a RonGPT server',
  connectLead: 'Enter the address of your RonGPT server. You can find it in “Server Activation RonGPT” or ask your administrator.',
  serverAddress: 'Server address',
  connect: 'Connect',
  connecting: 'Connecting…',
  unreachable: 'The server could not be reached: {error}',
  notRonGPT: 'No RonGPT server is running at this address.',
  invalidUrl: 'Enter a valid address, e.g. http://192.168.1.20:3000',
  offlineTitle: 'Cannot reach the server',
  offlineText: 'RonGPT could not reach {url}. Check that the server is running and that this computer is on the same network.',
  retry: 'Try again',
  changeServer: 'Change server…',
  updateReadyTitle: 'Update ready',
  updateReady: 'RonGPT {version} has been downloaded. Restart now to install it?',
  restartNow: 'Restart now',
  later: 'Later',
  file: 'File',
  pickFolder: 'Choose a folder for the AI',
  folderMissing: 'This folder is not known on this computer. Choose it again here.',
  view: 'View',
  help: 'Help',
  reload: 'Reload',
  quit: 'Quit',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetZoom: 'Actual size',
  fullscreen: 'Full screen',
  checkUpdates: 'Check for updates',
  noUpdates: 'RonGPT is up to date ({version}).',
  updateError: 'Update check failed: {error}',
  about: 'About RonGPT',
  aboutText: 'RonGPT {version}\nDeveloped by Ronyx\nPowered by Magic Services',
};

function strings(locale) {
  return String(locale || '').toLowerCase().startsWith('en') ? EN : DE;
}

function format(s, vars = {}) {
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
}

module.exports = { strings, format, DE, EN };
