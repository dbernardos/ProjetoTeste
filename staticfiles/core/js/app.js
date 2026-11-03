/**
 * app.js — comportamento "de aplicativo" compartilhado por todas as páginas.
 *
 * Carregado no fim do <body> (base.html), antes dos scripts de cada página.
 * Expõe window.App com: toast(), haptic(), keepAwake().
 *
 * Marcações HTML que ele entende:
 *   [data-segmented]                      grupo de botões [data-value] (dispara "segmentchange")
 *   [data-tabs] + [data-tab-btn]          abas; os painéis são [data-tab-panel] dentro de data-tabs-scope
 *   input[data-filter="#alvo"]            filtra os [data-filter-row] do alvo enquanto digita
 *   [data-haptic]                         vibração curta ao tocar (Android)
 */
(function () {
  'use strict';

  const App = (window.App = window.App || {});
  const html = document.documentElement;

  /* ------------------------------------------------------------------ */
  /* Avisos (toasts)                                                    */
  /* ------------------------------------------------------------------ */
  App.toast = function (message, options) {
    const opts = options || {};
    const host = document.getElementById('toast-stack');
    if (!host) return null;

    const el = document.createElement('div');
    el.className = 'toast' + (opts.tone ? ' is-' + opts.tone : '');
    el.setAttribute('role', 'status');

    const text = document.createElement('span');
    text.className = 'toast-msg';
    text.textContent = message;
    el.appendChild(text);

    function close() {
      if (el.parentNode) el.parentNode.removeChild(el);
    }

    (opts.actions || []).forEach(function (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm ' + (action.primary ? 'btn-primary' : 'btn-secondary');
      button.textContent = action.label;
      button.addEventListener('click', function () {
        close();
        if (action.onClick) action.onClick();
      });
      el.appendChild(button);
    });

    host.appendChild(el);
    if (opts.timeout !== 0) setTimeout(close, opts.timeout || 4000);
    el.close = close;
    return el;
  };

  /* ------------------------------------------------------------------ */
  /* Vibração curta (onde houver suporte)                               */
  /* ------------------------------------------------------------------ */
  App.haptic = function (ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms || 15);
    } catch (e) { /* ignora */ }
  };

  document.addEventListener('click', function (event) {
    if (event.target.closest && event.target.closest('[data-haptic]')) App.haptic(12);
  });

  /* ------------------------------------------------------------------ */
  /* Manter a tela acesa (Wake Lock) durante a simulação / exame        */
  /* ------------------------------------------------------------------ */
  let wakeLock = null;
  let wantAwake = false;

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function () { wakeLock = null; });
    } catch (e) { /* bateria fraca ou sem permissão: ignora */ }
  }

  App.keepAwake = function (on) {
    wantAwake = !!on;
    if (wantAwake) {
      acquireWakeLock();
    } else if (wakeLock) {
      wakeLock.release().catch(function () {});
      wakeLock = null;
    }
  };

  // O navegador solta o bloqueio quando a aba some; pega de novo ao voltar.
  document.addEventListener('visibilitychange', function () {
    if (wantAwake && document.visibilityState === 'visible' && !wakeLock) acquireWakeLock();
  });

  /* ------------------------------------------------------------------ */
  /* Conexão: aviso quando cai / volta                                  */
  /* ------------------------------------------------------------------ */
  let offlineToast = null;

  function handleOffline() {
    html.classList.add('is-offline');
    if (!offlineToast) {
      offlineToast = App.toast('Sem conexão com o servidor.', { tone: 'warn', timeout: 0 });
    }
  }

  function handleOnline() {
    html.classList.remove('is-offline');
    if (offlineToast) {
      offlineToast.close();
      offlineToast = null;
      App.toast('Conexão restabelecida.', { tone: 'ok' });
    }
  }

  window.addEventListener('offline', handleOffline);
  window.addEventListener('online', handleOnline);
  if (!navigator.onLine) handleOffline();

  /* ------------------------------------------------------------------ */
  /* Instalação do app                                                  */
  /* ------------------------------------------------------------------ */
  const DISMISS_KEY = 'app.install.dismissedAt';
  const DISMISS_DAYS = 7;

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      navigator.standalone === true;
  }

  function recentlyDismissed() {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY));
      return !!at && Date.now() - at < DISMISS_DAYS * 864e5;
    } catch (e) { return false; }
  }

  function rememberDismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e) { /* ignora */ }
  }

  let installEvent = null;

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    installEvent = event;
    if (isStandalone() || recentlyDismissed()) return;

    App.toast('Instale o app para abrir em tela cheia e acessar mais rápido.', {
      timeout: 0,
      actions: [
        {
          label: 'Instalar',
          primary: true,
          onClick: async function () {
            if (!installEvent) return;
            installEvent.prompt();
            try { await installEvent.userChoice; } catch (e) { /* ignora */ }
            installEvent = null;
          },
        },
        { label: 'Agora não', onClick: rememberDismiss },
      ],
    });
  });

  window.addEventListener('appinstalled', function () {
    installEvent = null;
    App.toast('App instalado.', { tone: 'ok' });
  });

  // iOS não dispara beforeinstallprompt: mostra a instrução manual uma vez por semana.
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  window.addEventListener('load', function () {
    if (isIos && !isStandalone() && !recentlyDismissed()) {
      App.toast('Para instalar: toque em Compartilhar e depois em "Adicionar à Tela de Início".', {
        timeout: 0,
        actions: [{ label: 'Ok', onClick: rememberDismiss }],
      });
    }
  });

  /* ------------------------------------------------------------------ */
  /* Service worker: registro e aviso de nova versão                    */
  /* ------------------------------------------------------------------ */
  if ('serviceWorker' in navigator && document.body.dataset.swUrl) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;

    // Só recarrega quando uma versão NOVA assume (não na primeira instalação).
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });

    window.addEventListener('load', async function () {
      try {
        const registration = await navigator.serviceWorker.register(document.body.dataset.swUrl, { scope: '/' });

        const offerUpdate = function (worker) {
          App.toast('Nova versão do app disponível.', {
            timeout: 0,
            actions: [{
              label: 'Atualizar',
              primary: true,
              onClick: function () { worker.postMessage({ type: 'SKIP_WAITING' }); },
            }],
          });
        };

        if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration.waiting);

        registration.addEventListener('updatefound', function () {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', function () {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
          });
        });

        // Ao voltar para o app (ex.: reabrir o PWA), procura versão nova.
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') registration.update().catch(function () {});
        });
      } catch (error) {
        console.error('Falha ao registrar o Service Worker:', error);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Controle segmentado                                                */
  /* ------------------------------------------------------------------ */
  document.querySelectorAll('[data-segmented]').forEach(function (group) {
    const buttons = Array.from(group.querySelectorAll('[data-value]'));

    function select(button) {
      buttons.forEach(function (b) {
        const on = b === button;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      group.dataset.value = button.dataset.value;
    }

    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        if (group.dataset.value === button.dataset.value) return;
        select(button);
        group.dispatchEvent(new CustomEvent('segmentchange', { bubbles: true, detail: { value: button.dataset.value } }));
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* Abas                                                               */
  /* ------------------------------------------------------------------ */
  document.querySelectorAll('[data-tabs]').forEach(function (group) {
    const scope = (group.dataset.tabsScope && document.querySelector(group.dataset.tabsScope)) || document;
    const buttons = Array.from(group.querySelectorAll('[data-tab-btn]'));
    const panels = Array.from(scope.querySelectorAll('[data-tab-panel]'));
    const storageKey = 'app.tab.' + location.pathname;
    if (!buttons.length) return;

    function select(name) {
      buttons.forEach(function (b) {
        const on = b.dataset.tabBtn === name;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      panels.forEach(function (p) {
        p.classList.toggle('is-active', p.dataset.tabPanel === name);
      });
      try { sessionStorage.setItem(storageKey, name); } catch (e) { /* ignora */ }
    }

    buttons.forEach(function (button, index) {
      button.addEventListener('click', function () { select(button.dataset.tabBtn); });
      button.addEventListener('keydown', function (event) {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        const next = buttons[(index + step + buttons.length) % buttons.length];
        next.focus();
        select(next.dataset.tabBtn);
      });
    });

    let initial = null;
    try { initial = sessionStorage.getItem(storageKey); } catch (e) { /* ignora */ }
    if (!buttons.some(function (b) { return b.dataset.tabBtn === initial; })) {
      const preset = buttons.find(function (b) { return b.classList.contains('is-active'); }) || buttons[0];
      initial = preset.dataset.tabBtn;
    }
    select(initial);
  });

  /* ------------------------------------------------------------------ */
  /* Busca instantânea em listas                                        */
  /* ------------------------------------------------------------------ */
  function normalize(text) {
    return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  document.querySelectorAll('input[data-filter]').forEach(function (input) {
    const target = document.querySelector(input.dataset.filter);
    if (!target) return;
    const emptyMessage = input.dataset.filterEmpty ? document.querySelector(input.dataset.filterEmpty) : null;
    const rows = Array.from(target.querySelectorAll('[data-filter-row]'));
    const haystacks = rows.map(function (row) { return normalize(row.textContent); });

    input.addEventListener('input', function () {
      const query = normalize(input.value.trim());
      let visible = 0;
      rows.forEach(function (row, i) {
        const match = !query || haystacks[i].indexOf(query) !== -1;
        row.hidden = !match;
        if (match) visible += 1;
      });
      if (emptyMessage) emptyMessage.hidden = visible !== 0 || rows.length === 0;
    });
  });
})();
