(function () {
    'use strict';

    function reveal(elements) {
        elements.forEach(function (el) {
            el.classList.add('is-visible');
        });
    }

    var reduceMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var hasIO = 'IntersectionObserver' in window;

    var observer = hasIO ? new IntersectionObserver(function (entries, obs) {
        entries.forEach(function (entry) {
            if (entry.isIntersecting) {
                entry.target.classList.add('is-visible');
                obs.unobserve(entry.target);
            }
        });
    }, { threshold: 0.01, rootMargin: '0px 0px -10px 0px' }) : null;

    function applyDelay(el, precomputedIndex) {
        if (el.dataset.delay && !el.style.getPropertyValue('--anim-delay')) {
            el.style.setProperty('--anim-delay', parseInt(el.dataset.delay, 10) + 'ms');
        }

        var group = el.closest('[data-animate-group]');
        if (group && !el.style.getPropertyValue('--anim-delay')) {
            var rawStep = parseInt(group.dataset.animateStep, 10) || 50;
            var step = Math.min(rawStep, 60);
            var index = typeof precomputedIndex === 'number' ? precomputedIndex : -1;
            if (index < 0) {
                index = (group.__valuonAnimCount || 0);
                group.__valuonAnimCount = index + 1;
            }
            el.style.setProperty('--anim-delay', Math.min(index * step, 240) + 'ms');
        }
    }

    function watch(el, precomputedIndex) {
        if (el.dataset.animateBound) return;
        el.dataset.animateBound = '1';

        applyDelay(el, precomputedIndex);

        if (reduceMotion || !hasIO) {
            reveal([el]);
            return;
        }

        observer.observe(el);
    }

    function scan(root) {
        if (!root || root.nodeType !== 1 && root.nodeType !== 9) return;
        var nodes = [];
        if (root.matches && root.matches('[data-animate]')) nodes.push(root);
        if (root.querySelectorAll) {
            var found = root.querySelectorAll('[data-animate]');
            for (var i = 0; i < found.length; i++) nodes.push(found[i]);
        }
        if (!nodes.length) return;

        // Track per-group counters in O(N) instead of O(N^2) querySelectorAll per node
        var groupCounters = new Map();
        for (var j = 0; j < nodes.length; j++) {
            var el = nodes[j];
            if (el.dataset.animateBound) continue;
            var grp = el.closest('[data-animate-group]');
            if (grp) {
                var idx = groupCounters.has(grp) ? groupCounters.get(grp) : (grp.__valuonAnimCount || 0);
                groupCounters.set(grp, idx + 1);
                grp.__valuonAnimCount = idx + 1;
                watch(el, idx);
            } else {
                watch(el);
            }
        }
    }

    function init() {
        scan(document);

        if (!('MutationObserver' in window)) return;

        var pendingNodes = new Set();
        var rafScheduled = false;

        function flushPending() {
            rafScheduled = false;
            var batch = Array.from(pendingNodes);
            pendingNodes.clear();
            for (var i = 0; i < batch.length; i++) {
                if (batch[i].isConnected) scan(batch[i]);
            }
        }

        var mutationObserver = new MutationObserver(function (mutations) {
            for (var i = 0; i < mutations.length; i++) {
                var added = mutations[i].addedNodes;
                for (var j = 0; j < added.length; j++) {
                    var node = added[j];
                    if (node.nodeType === 1) pendingNodes.add(node);
                }
            }
            if (pendingNodes.size > 0 && !rafScheduled) {
                rafScheduled = true;
                requestAnimationFrame(flushPending);
            }
        });

        mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();