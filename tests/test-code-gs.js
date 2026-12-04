const fs = require('fs');
const vm = require('vm');

const code = fs.readFileSync('apps-script/Code.gs', 'utf8');

const sandbox = {
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => {
        if (key === 'FIREBASE_API_KEY') return 'test-key';
        if (key === 'FIREBASE_PROJECT_ID') return 'test-project';
        if (key === 'SENDER_NAME') return 'Test Sender';
        if (key === 'SCHOOL_NAME') return 'Test School';
        return null;
      }
    })
  },
  MailApp: {
    getRemainingDailyQuota: () => 100,
    sendEmail: (options) => {}
  },
  UrlFetchApp: {
    fetch: () => ({
      getResponseCode: () => 200,
      getContentText: () => '{}'
    })
  },
  ContentService: {
    createTextOutput: (s) => ({
      setMimeType: () => {},
      getContent: () => s
    }),
    MimeType: { JSON: 'application/json' }
  },
  Utilities: {
    formatDate: (d, tz, f) => 'formatted-date',
    sleep: () => {}
  },
  console: console
};

try {
  vm.createContext(sandbox);
  const script = new vm.Script(code);
  script.runInContext(sandbox);
  console.log('✓ Code.gs successfully compiled and evaluated in vm.Script');

  // Test escapeHtml
  const testInput = '<b>"x"</b>\'&';
  const escaped = sandbox.escapeHtml(testInput);
  console.log('escapeHtml test input:', testInput);
  console.log('escapeHtml test output:', escaped);
  const expected = '&lt;b&gt;&quot;x&quot;&lt;/b&gt;&#39;&amp;';
  if (escaped === expected) {
    console.log('✓ escapeHtml matches expected output');
  } else {
    console.error('✗ escapeHtml mismatch: expected ' + expected + ', got ' + escaped);
    process.exit(1);
  }
} catch (e) {
  console.error('Error running Code.gs in vm.Script:', e);
  process.exit(1);
}

