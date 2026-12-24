import { logError } from './security.js?v=202612240753';

// One instance per dashboard. While loading, only the most recent click or redraw matters.
export function lazyPanel(load, dependencies, errorKey = 'ui_failed_to_update_data_try_again') {
    let current;
    let pending;
    let modulePromise;
    let sequence = 0;

    function loadModule() {
        return modulePromise ??= Promise.resolve().then(load).catch(error => {
            modulePromise = undefined;
            throw error;
        });
    }

    function prepare() {
        if (!pending) {
            pending = loadModule().then(module => {
                current = module.createPanel(dependencies());
            }).catch(error => {
                pending = undefined;
                logError('dashboard:loadPanel', error);
                window.showToast(window.t(errorKey), 'error');
            });
        }
        return pending;
    }

    return {
        get current() { return current; },
        // A speculative request must not initialize the panel or show a toast.
        preload: () => loadModule().catch(() => {}),
        prepare,
        cancelPending() { sequence++; },
        async run(action) {
            if (!current) {
                const request = ++sequence;
                await prepare();
                if (!current || request !== sequence) return;
            }
            try {
                await action(current);
            } catch (error) {
                logError('dashboard:panelAction', error);
                window.showToast(window.t(errorKey), 'error');
            }
        }
    };
}
