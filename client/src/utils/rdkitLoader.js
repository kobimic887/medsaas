import script from '@rdkit/rdkit?url';
import wasm from '@rdkit/rdkit/RDKit_minimal.wasm?url';

// Vite hashes both files from one pinned package. Importing URLs downloads
// neither asset. The classic worker resolves relative paths against itself.
export const rdkitAssets = {
    script: new URL(script, document.baseURI).href,
    wasm: new URL(wasm, document.baseURI).href,
};

window.rdkitModule = null;
window.rdkitLoaded = false;
window.rdkitError = null;

// Resolves with the RDKit module. Safe to call any number of times and
// from anywhere — the work happens once and every caller awaits the same
// promise, so two components mounting together do not fetch it twice.
window.loadRDKit = (function () {
    var pending = null;

    function injectScript(src) {
        return new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            script.src = src;
            script.onload = resolve;
            script.onerror = function () { reject(new Error('Failed to load ' + src)); };
            document.head.appendChild(script);
        });
    }

    return function loadRDKit() {
        if (window.rdkitModule) return Promise.resolve(window.rdkitModule);
        if (pending) return pending;

        pending = (async function () {
            if (typeof window.initRDKitModule !== 'function') {
                await injectScript(rdkitAssets.script);
            }
            if (typeof window.initRDKitModule !== 'function') {
                throw new Error('RDKit script loaded but initRDKitModule is not defined');
            }
            // This is the bundle's own entry point, and the thing the old
            // loader never called. It returns a promise for the module.
            var rdkit = await window.initRDKitModule({ locateFile: () => rdkitAssets.wasm });
            window.rdkitError = null;
            window.rdkitModule = rdkit;
            window.rdkitLoaded = true;
            return rdkit;
        })();

        pending = pending.catch(function (error) {
            window.rdkitError = error;
            pending = null;   // let a later caller retry rather than caching the failure
            throw error;
        });

        return pending;
    };
})();
