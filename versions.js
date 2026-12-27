// Vanilla release catalog and legacy profiles tested for ChunkPilot 1.0.2.
// Numbers are managed Java versions. Strings are supplied server labels.
const versions = {
  "26.4.1": 25,
  "26.4": 25,
  "26.3": 25,
  "26.2": 25,
  "26.1.2": 25,
  "26.1.1": 25,
  "26.1": 25,
  "1.21.11": 21,
  "1.21.10": 21,
  "1.21.9": 21,
  "1.21.8": 21,
  "1.21.7": 21,
  "1.21.6": 21,
  "1.21.5": 21,
  "1.21.4": 21,
  "1.21.3": 21,
  "1.21.2": 21,
  "1.21.1": 21,
  "1.21": 21,
  "1.20.6": 21,
  "1.20.5": 21,
  "1.20.4": 17,
  "1.20.3": 17,
  "1.20.2": 17,
  "1.20.1": 17,
  "1.20": 17,
  "1.19.4": 17,
  "1.19.3": 17,
  "1.19.2": 17,
  "1.19.1": 17,
  "1.19": 17,
  "1.18.2": 17,
  "1.18.1": 17,
  "1.18": 17,
  "1.17.1": 16,
  "1.17": 16,
  "1.16.5": 8,
  "1.16.4": 8,
  "1.16.3": 8,
  "1.16.2": 8,
  "1.16.1": 8,
  "1.16": 8,
  "1.15.2": 8,
  "1.15.1": 8,
  "1.15": 8,
  "1.14.4": 8,
  "1.14.3": 8,
  "1.14.2": 8,
  "1.14.1": 8,
  "1.14": 8,
  "1.13.2": 8,
  "1.13.1": 8,
  "1.13": 8,
  "1.12.2": 8,
  "1.12.1": 8,
  "1.12": 8,
  "1.11.2": 8,
  "1.11.1": 8,
  "1.11": 8,
  "1.10.2": 8,
  "1.10.1": 8,
  "1.10": 8,
  "1.9.4": 8,
  "1.9.3": 8,
  "1.9.2": 8,
  "1.9.1": 8,
  "1.9": 8,
  "1.8.9": 8,
  "1.8.8": 8,
  "1.8.7": 8,
  "1.8.6": 8,
  "1.8.5": 8,
  "1.8.4": 8,
  "1.8.3": 8,
  "1.8.2": 8,
  "1.8.1": 8,
  "1.8": 8,
  "1.7.10": 8,
  "1.7.9": 8,
  "1.7.8": 8,
  "1.7.7": 8,
  "1.7.6": 8,
  "1.7.5": 8,
  "1.7.4": 8,
  "1.7.3": 8,
  "1.7.2": 8,
  "1.6.4": 8,
  "1.6.2": 8,
  "1.6.1": 8,
  "1.5.2": 8,
  "1.5.1": 8,
  "1.4.7": 8,
  "1.4.6": 8,
  "1.4.5": 8,
  "1.4.4": 8,
  "1.4.2": 8,
  "1.3.2": 8,
  "1.3.1": 8,
  "1.2.5": 8,
  "1.2.4": "1.2.4",
  "1.2.3": "1.2.3",
  "1.2.2": "1.2.2",
  "1.2.1": "1.2.1",
  "1.1": "1.1",
  "1.0": "1.0.0",
  "b1.8.1": "b1.8.1",
  "b1.8": "b1.8",
  "b1.7.3": "b1.7.3",
  "b1.7.2": "b1.7.2",
  "b1.7": "b1.7",
  "b1.6.6": "b1.6.6",
  "b1.6.5": "b1.6.5",
  "b1.6.4": "b1.6.4",
  "b1.6.3": "b1.6.3",
  "b1.6.2": "b1.6.2",
  "b1.6.1": "b1.6.1",
  "b1.6": "b1.6",
  "b1.5_01": "b1.5_01",
  "b1.5": "b1.5",
  "b1.4_01": "b1.4_01",
  "b1.4": "b1.4",
  "b1.3_01": "b1.3-1731",
  "b1.3b": "b1.3-1731",
  "b1.2_02": "b1.2_01",
  "b1.2_01": "b1.2_01",
  "b1.2": "b1.2",
  "b1.1_02": "b1.1_02",
  "b1.1_01": "b1.1_01",
  "b1.0.2": "b1.1_01",
  "b1.0_01": "b1.0_01",
  "b1.0": "b1.0",
  "a1.2.6": "a0.2.8",
  "a1.2.5": "a0.2.8",
  "a1.2.4_01": "a0.2.8",
  "a1.2.3_04": "a0.2.5_02",
  "a1.2.3_02": "a0.2.5_02",
  "a1.2.3_01": "a0.2.5_02",
  "a1.2.3": "a0.2.5_02",
  "a1.2.2b": "a0.2.4",
  "a1.2.2a": "a0.2.4",
  "a1.2.1_01": "a0.2.3",
  "a1.2.1": "a0.2.3",
  "a1.2.0_02": "a0.2.3",
  "a1.2.0_01": "a0.2.3",
  "a1.2.0": "a0.2.3",
  "a1.1.2_01": "a0.2.1",
  "a1.1.2": "a0.2.1",
  "a1.1.0": "a0.2.1",
  "a1.0.17_04": "a0.1.4",
  "a1.0.17_02": "a0.1.4",
  "a1.0.16": "a0.1.3",
  "a1.0.15": "a0.1.0",
  "a1.0.14": null,
  "a1.0.11": null,
  "a1.0.5_01": null,
  "a1.0.4": null,
  "inf-20100618": null,
  "c0.30_01c": null,
  "c0.0.13a": null,
  "c0.0.13a_03": null,
  "c0.0.11a": null,
  "rd-161348": null,
  "rd-160052": null,
  "rd-20090515": null,
  "rd-132328": null,
  "rd-132211": null
};

const versionInput = document.querySelector('#version');
const choicesList = document.querySelector('#versions-list');
for (const id of Object.keys(versions)) {
  const option = document.createElement('option');
  option.value = id;
  choicesList.append(option);
}
function showVersion() {
  const key = versionInput.value.trim().toLowerCase()
    .replace(/^minecraft\s*/, '').replace(/^alpha\s*v?/, 'a').replace(/^beta\s*v?/, 'b');
  const id = key === '1.0.0' ? '1.0' : key;
  const match = Object.hasOwn(versions, id) ? versions[id] : undefined;
  let title, detail;
  if (!id) {
    title = '99 direct installs · 53 imports';
    detail = 'Search stable releases, Alpha or Beta.';
  } else if (typeof match === 'number') {
    title = id + ' · Direct install';
    detail = 'Choose Vanilla in Create server. ChunkPilot can install the official server and Java ' + match + '.';
  } else if (typeof match === 'string') {
    title = id + ' · Bring JAR';
    detail = 'Use dedicated server ' + match + ' with Java 8. Keep it private. Legacy sign-in may fail.';
  } else if (match === null) {
    title = 'No managed server profile';
    detail = 'This early client is outside the supported multiplayer versions.';
  } else {
    title = 'No exact match';
    detail = 'Use the full version ID. For snapshots or newer releases, check the catalog in the app.';
  }
  document.querySelector('#match-title').textContent = title;
  document.querySelector('#match-detail').textContent = detail;
}
versionInput.addEventListener('input', showVersion);
showVersion();
document.querySelector('#versions').hidden = false;
