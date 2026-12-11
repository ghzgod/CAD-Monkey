// The app page for test/app.drive.mjs: loads the real entry point and tells the driver when init has finished.
// Playwright drives the page ( setInputFiles, viewports, screenshots ) and sets window.__result itself.
import '../src/main.js';

window.__booted = window.cadMonkey.app.readyPromise.then( () => true );
