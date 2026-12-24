// supabase/functions/_shared/i18n.ts
// Shared 6-language localization (en, ru, et, de, fr, es) for Valuon Edge Functions
// (Web Push, Telegram alerts, Telegram bot replies).

export type ValuonLang = 'en' | 'ru' | 'et' | 'de' | 'fr' | 'es';

export const SUPPORTED_LANGS: readonly ValuonLang[] = ['en', 'ru', 'et', 'de', 'fr', 'es'];

export function normalizeLang(raw: unknown, fallback: ValuonLang = 'en'): ValuonLang {
  if (typeof raw !== 'string') return fallback;
  const base = raw.trim().toLowerCase().slice(0, 2) as ValuonLang;
  return (SUPPORTED_LANGS as readonly string[]).includes(base) ? base : fallback;
}

export function getTelegramOpenButton(notifType: string, lang: ValuonLang): string {
  const isReceipt = notifType === 'receipt_issued';
  switch (lang) {
    case 'ru': return isReceipt ? '🧾 Открыть чек в Valuon' : 'Открыть в Valuon';
    case 'et': return isReceipt ? '🧾 Ava kviitung Valuonis' : 'Ava Valuonis';
    case 'de': return isReceipt ? '🧾 Beleg in Valuon öffnen' : 'In Valuon öffnen';
    case 'fr': return isReceipt ? '🧾 Ouvrir le reçu dans Valuon' : 'Ouvrir dans Valuon';
    case 'es': return isReceipt ? '🧾 Abrir recibo en Valuon' : 'Abrir en Valuon';
    default: return isReceipt ? '🧾 Open receipt in Valuon' : 'Open in Valuon';
  }
}

export function getTestPushMessage(lang: ValuonLang): { title: string; body: string } {
  switch (lang) {
    case 'ru':
      return {
        title: 'Valuon — уведомления включены',
        body: 'Вы будете получать напоминания о гарантиях и новых чеках.',
      };
    case 'et':
      return {
        title: 'Valuon — teavitused on lubatud',
        body: 'Saad meeldetuletusi garantiide ja uute kviitungite kohta.',
      };
    case 'de':
      return {
        title: 'Valuon — Benachrichtigungen aktiviert',
        body: 'Du erhältst Garantieerinnerungen und Hinweise zu neuen Belegen.',
      };
    case 'fr':
      return {
        title: 'Valuon — notifications activées',
        body: 'Vous recevrez des rappels de garantie et des alertes pour les nouveaux reçus.',
      };
    case 'es':
      return {
        title: 'Valuon — notificaciones activadas',
        body: 'Recibirás recordatorios de garantía y avisos de nuevos recibos.',
      };
    default:
      return {
        title: 'Valuon — notifications enabled',
        body: 'You will receive warranty reminders and new receipt alerts.',
      };
  }
}

export function formatPushNotification(
  row: { type: string; payload: Record<string, unknown> },
  rawLang: unknown,
): { title: string; body: string; url: string } {
  const lang = normalizeLang(rawLang, 'en');
  const p = row.payload || {};
  const receiptNum = p.receipt_number ? `#RCP-${p.receipt_number}` : '';
  const shop = String(p.shop_name || 'Valuon');
  const defaultItem: Record<ValuonLang, string> = {
    en: 'Item', ru: 'Товар', et: 'Toode', de: 'Artikel', fr: 'Article', es: 'Artículo',
  };
  const item = String(p.item_name || defaultItem[lang]);
  const currency = String(p.currency || 'EUR');
  const fmtAmt = (val: unknown) => {
    const n = Number(val);
    return Number.isFinite(n) ? `${n.toFixed(2)} ${currency}` : '';
  };

  switch (row.type) {
    case 'weekly_digest': {
      const a = Number(p.active_warranties) || 0;
      const e = Number(p.expiring_30d) || 0;
      const n = Number(p.new_receipts_7d) || 0;
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Valuon Weekly Digest', body: `Active warranties: ${a} · Expiring in 30d: ${e} · New receipts: ${n}` },
        ru: { title: 'Еженедельная сводка Valuon', body: `Активных гарантий: ${a} · Истекают за 30 дн.: ${e} · Новых чеков: ${n}` },
        et: { title: 'Valuoni iganädalane kokkuvõte', body: `Aktiivsed garantiid: ${a} · Aegub 30 p jooksul: ${e} · Uued kviitungid: ${n}` },
        de: { title: 'Valuon Wochenübersicht', body: `Aktive Garantien: ${a} · Laufen in 30 T. ab: ${e} · Neue Belege: ${n}` },
        fr: { title: 'Résumé hebdomadaire Valuon', body: `Garanties actives : ${a} · Expirent sous 30 j : ${e} · Nouveaux reçus : ${n}` },
        es: { title: 'Resumen semanal de Valuon', body: `Garantías activas: ${a} · Vencen en 30 d: ${e} · Nuevos recibos: ${n}` },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'phone_linked': {
      const ph = String(p.phone || '');
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Phone number linked', body: `Phone ${ph} verified via Telegram.` },
        ru: { title: 'Номер телефона привязан', body: `Номер ${ph} подтверждён через Telegram.` },
        et: { title: 'Telefoninumber seotud', body: `Number ${ph} kinnitati Telegrami kaudu.` },
        de: { title: 'Telefonnummer verknüpft', body: `Nummer ${ph} wurde über Telegram bestätigt.` },
        fr: { title: 'Numéro de téléphone associé', body: `Le numéro ${ph} a été vérifié via Telegram.` },
        es: { title: 'Teléfono vinculado', body: `El número ${ph} se verificó mediante Telegram.` },
      };
      return { ...map[lang], url: '/dashboard#view-settings' };
    }
    case 'phone_unlinked': {
      const ph = String(p.phone || '');
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Phone number removed', body: `Phone ${ph} has been unlinked from your account.` },
        ru: { title: 'Номер телефона удалён', body: `Номер ${ph} отвязан от вашего аккаунта.` },
        et: { title: 'Telefoninumber eemaldatud', body: `Number ${ph} eemaldati sinu kontolt.` },
        de: { title: 'Telefonnummer entfernt', body: `Nummer ${ph} wurde von deinem Konto getrennt.` },
        fr: { title: 'Numéro de téléphone supprimé', body: `Le numéro ${ph} a été dissocié de votre compte.` },
        es: { title: 'Teléfono eliminado', body: `El número ${ph} se desvinculó de tu cuenta.` },
      };
      return { ...map[lang], url: '/dashboard#view-settings' };
    }
    case 'receipt_issued': {
      const amt = fmtAmt(p.gross_total);
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `New receipt ${receiptNum}`.trim(), body: `${shop} issued a receipt for ${amt}.` },
        ru: { title: `Новый чек ${receiptNum}`.trim(), body: `Магазин «${shop}» выписал чек на ${amt}.` },
        et: { title: `Uus kviitung ${receiptNum}`.trim(), body: `${shop} väljastas kviitungi summas ${amt}.` },
        de: { title: `Neuer Beleg ${receiptNum}`.trim(), body: `${shop} hat einen Beleg über ${amt} ausgestellt.` },
        fr: { title: `Nouveau reçu ${receiptNum}`.trim(), body: `${shop} a émis un reçu de ${amt}.` },
        es: { title: `Nuevo recibo ${receiptNum}`.trim(), body: `${shop} emitió un recibo por ${amt}.` },
      };
      const id = typeof p.receipt_id === 'string' ? p.receipt_id : '';
      const query = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? `?highlight=${id}` : '';
      return { ...map[lang], url: `/dashboard${query}#view-receipts` };
    }
    case 'receipt_claimed': {
      const amt = fmtAmt(p.gross_total);
      const rawBuyer = p.customer_email ? String(p.customer_email) : '';
      const buyer = /@telegram\.valuon\.local$/i.test(rawBuyer) ? '' : rawBuyer;
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: {
          title: `Receipt ${receiptNum} claimed`.trim(),
          body: buyer ? `Customer (${buyer}) linked receipt for ${amt} via QR.` : `Customer linked receipt for ${amt} via QR.`,
        },
        ru: {
          title: `Чек ${receiptNum} привязан`.trim(),
          body: buyer ? `Покупатель (${buyer}) забрал чек на ${amt} по QR-коду.` : `Покупатель забрал чек на ${amt} по QR-коду.`,
        },
        et: {
          title: `Kviitung ${receiptNum} salvestatud`.trim(),
          body: buyer ? `Ostja (${buyer}) sidus QR-iga kviitungi summas ${amt}.` : `Ostja sidus QR-iga kviitungi summas ${amt}.`,
        },
        de: {
          title: `Beleg ${receiptNum} übernommen`.trim(),
          body: buyer ? `Kunde (${buyer}) hat den Beleg über ${amt} per QR übernommen.` : `Kunde hat den Beleg über ${amt} per QR übernommen.`,
        },
        fr: {
          title: `Reçu ${receiptNum} récupéré`.trim(),
          body: buyer ? `Le client (${buyer}) a associé le reçu de ${amt} via QR.` : `Le client a associé le reçu de ${amt} via QR.`,
        },
        es: {
          title: `Recibo ${receiptNum} guardado`.trim(),
          body: buyer ? `El cliente (${buyer}) vinculó el recibo de ${amt} por QR.` : `El cliente vinculó el recibo de ${amt} por QR.`,
        },
      };
      return { ...map[lang], url: '/business' };
    }
    case 'receipt_voided': {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `Receipt ${receiptNum} voided`.trim(), body: `${shop} voided the receipt.` },
        ru: { title: `Чек ${receiptNum} аннулирован`.trim(), body: `Магазин «${shop}» аннулировал чек.` },
        et: { title: `Kviitung ${receiptNum} tühistatud`.trim(), body: `${shop} tühistas kviitungi.` },
        de: { title: `Beleg ${receiptNum} storniert`.trim(), body: `${shop} hat den Beleg storniert.` },
        fr: { title: `Reçu ${receiptNum} annulé`.trim(), body: `${shop} a annulé le reçu.` },
        es: { title: `Recibo ${receiptNum} anulado`.trim(), body: `${shop} anuló el recibo.` },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'receipt_refunded': {
      const amt = fmtAmt(p.gross_total ?? p.refunded_amount);
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `Refund on receipt ${receiptNum}`.trim(), body: `${shop} issued a full refund (${amt}).` },
        ru: { title: `Возврат по чеку ${receiptNum}`.trim(), body: `Магазин «${shop}» оформил полный возврат (${amt}).` },
        et: { title: `Tagasimakse kviitungil ${receiptNum}`.trim(), body: `${shop} tegi täieliku tagasimakse (${amt}).` },
        de: { title: `Erstattung für Beleg ${receiptNum}`.trim(), body: `${shop} hat den vollen Betrag erstattet (${amt}).` },
        fr: { title: `Remboursement du reçu ${receiptNum}`.trim(), body: `${shop} a effectué un remboursement intégral (${amt}).` },
        es: { title: `Reembolso del recibo ${receiptNum}`.trim(), body: `${shop} realizó un reembolso total (${amt}).` },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'receipt_partially_refunded': {
      const amt = fmtAmt(p.amount_delta ?? p.refunded_amount);
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `Partial refund ${receiptNum}`.trim(), body: `${shop} refunded part of your order (${amt}).` },
        ru: { title: `Частичный возврат ${receiptNum}`.trim(), body: `Магазин «${shop}» вернул часть позиций (${amt}).` },
        et: { title: `Osaline tagasimakse ${receiptNum}`.trim(), body: `${shop} tagastas osa tellimusest (${amt}).` },
        de: { title: `Teilerstattung ${receiptNum}`.trim(), body: `${shop} hat einen Teil deiner Bestellung erstattet (${amt}).` },
        fr: { title: `Remboursement partiel ${receiptNum}`.trim(), body: `${shop} a remboursé une partie de votre commande (${amt}).` },
        es: { title: `Reembolso parcial ${receiptNum}`.trim(), body: `${shop} reembolsó parte de tu pedido (${amt}).` },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'warranty_expiring_today': {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `Warranty for "${item}" expires today`, body: 'Last day of warranty. Check device condition.' },
        ru: { title: `Гарантия «${item}» истекает сегодня`, body: 'Последний день гарантии. Проверьте состояние устройства.' },
        et: { title: `Toote «${item}» garantii lõpeb täna`, body: 'Viimane garantiipäev. Kontrolli seadme seisukorda.' },
        de: { title: `Garantie für „${item}“ läuft heute ab`, body: 'Letzter Garantietag. Prüfe den Zustand des Geräts.' },
        fr: { title: `La garantie de « ${item} » expire aujourd'hui`, body: 'Dernier jour de garantie. Vérifiez l’état de l’appareil.' },
        es: { title: `La garantía de «${item}» vence hoy`, body: 'Último día de garantía. Revisa el estado del producto.' },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'warranty_expired': {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: `Warranty for "${item}" has expired`, body: 'The warranty period has ended.' },
        ru: { title: `Гарантия «${item}» истекла`, body: 'Срок гарантийного обслуживания завершён.' },
        et: { title: `Toote «${item}» garantii on lõppenud`, body: 'Garantiiperiood on lõppenud.' },
        de: { title: `Garantie für „${item}“ ist abgelaufen`, body: 'Die Garantiezeit ist beendet.' },
        fr: { title: `La garantie de « ${item} » a expiré`, body: 'La période de garantie est terminée.' },
        es: { title: `La garantía de «${item}» ha expirado`, body: 'El periodo de garantía ha finalizado.' },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
    case 'warranty_expiring_7d':
    case 'warranty_expiring_30d': {
      let days: number | null = null;
      if (typeof p.warranty_end_date === 'string') {
        const endMs = Date.parse(`${p.warranty_end_date}T00:00:00Z`);
        const now = new Date();
        const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        const d = Math.round((endMs - todayMs) / 86400000);
        if (Number.isFinite(d) && d > 0) days = d;
      }
      const titles: Record<ValuonLang, string> = {
        en: `Warranty for "${item}" is expiring`,
        ru: `Гарантия «${item}» истекает`,
        et: `Toote «${item}» garantii hakkab lõppema`,
        de: `Garantie für „${item}“ läuft bald ab`,
        fr: `La garantie de « ${item} » expire bientôt`,
        es: `La garantía de «${item}» vence pronto`,
      };
      const bodiesWithDays: Record<ValuonLang, string> = {
        en: `${days} days left. Check device condition.`,
        ru: `Осталось ${days} дн. Проверьте состояние устройства.`,
        et: `Jäänud ${days} päeva. Kontrolli seadme seisukorda.`,
        de: `Noch ${days} Tage. Prüfe den Zustand des Geräts.`,
        fr: `Plus que ${days} jours. Vérifiez l’état de l’appareil.`,
        es: `Quedan ${days} días. Revisa el estado del producto.`,
      };
      const bodiesSoon: Record<ValuonLang, string> = {
        en: 'Warranty is expiring soon.',
        ru: 'Скоро истекает гарантия.',
        et: 'Garantii lõpeb peagi.',
        de: 'Die Garantie läuft bald ab.',
        fr: 'La garantie expire bientôt.',
        es: 'La garantía vence pronto.',
      };
      return {
        title: titles[lang],
        body: days !== null ? bodiesWithDays[lang] : bodiesSoon[lang],
        url: '/dashboard#view-notifications',
      };
    }
    case 'setup_email': {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Add your email address', body: 'Link an email in Settings to keep access to your Valuon account.' },
        ru: { title: 'Добавьте email в настройках', body: 'Привяжите почту, чтобы не потерять доступ к аккаунту Valuon.' },
        et: { title: 'Lisa oma e-posti aadress', body: 'Seo e-post seadetes, et säilitada ligipääs oma Valuoni kontole.' },
        de: { title: 'E-Mail-Adresse hinzufügen', body: 'Verknüpfe eine E-Mail in den Einstellungen für sicheren Kontozugriff.' },
        fr: { title: 'Ajoutez votre adresse e-mail', body: 'Liez un e-mail dans les paramètres pour sécuriser l’accès à votre compte.' },
        es: { title: 'Añade tu correo electrónico', body: 'Vincula un correo en Ajustes para proteger el acceso a tu cuenta.' },
      };
      return { ...map[lang], url: '/dashboard#view-settings' };
    }
    case 'setup_password': {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Set an account password', body: 'Create a password in Settings so you can sign in from any browser.' },
        ru: { title: 'Установите пароль для аккаунта', body: 'Задайте пароль в настройках, чтобы входить с любого браузера.' },
        et: { title: 'Määra konto parool', body: 'Loo seadetes parool, et saaksid sisse logida igast brauserist.' },
        de: { title: 'Kontopasswort festlegen', body: 'Lege in den Einstellungen ein Passwort für die Anmeldung im Browser fest.' },
        fr: { title: 'Définissez un mot de passe', body: 'Créez un mot de passe dans les paramètres pour vous connecter partout.' },
        es: { title: 'Configura una contraseña', body: 'Crea una contraseña en Ajustes para iniciar sesión desde cualquier navegador.' },
      };
      return { ...map[lang], url: '/dashboard#view-settings' };
    }
    default: {
      const map: Record<ValuonLang, { title: string; body: string }> = {
        en: { title: 'Valuon notification', body: 'You have a new update in your Valuon account.' },
        ru: { title: 'Уведомление Valuon', body: 'В вашем аккаунте Valuon появилось новое уведомление.' },
        et: { title: 'Valuoni teavitus', body: 'Sinu Valuoni kontol on uus teavitus.' },
        de: { title: 'Valuon-Benachrichtigung', body: 'Du hast eine neue Mitteilung in deinem Valuon-Konto.' },
        fr: { title: 'Notification Valuon', body: 'Vous avez une nouvelle notification dans votre compte Valuon.' },
        es: { title: 'Notificación de Valuon', body: 'Tienes una nueva notificación en tu cuenta de Valuon.' },
      };
      return { ...map[lang], url: '/dashboard#view-notifications' };
    }
  }
}

export interface TelegramBotStrings {
  statusConnected: (phone: string, alertsOn: boolean) => string;
  btnOpenValuon: string;
  btnSettings: string;
  welcomeUnlinked: string;
  btnOpenSettings: string;
  linkExpired: string;
  linkInUse: string;
  tapToShare: string;
  btnSharePhone: string;
  noActiveRequest: string;
  shareOwnPhone: string;
  invalidPhone: string;
  phoneTaken: string;
  telegramTaken: string;
  saveFailed: string;
  phoneVerified: (phone: string, boundCount: number) => string;
  btnOpenReceipts: string;
  btnReturn: string;
  alertsInfo: string;
}

export function getTelegramFarewellMessage(rawLang: unknown): string {
  const lang = normalizeLang(rawLang, 'en');
  switch (lang) {
    case 'ru':
      return '🗑 <b>Ваш аккаунт Valuon удалён.</b>\n\nЛичные данные, вещи и файлы чеков стёрты, уведомления в Telegram отключены.';
    case 'et':
      return '🗑 <b>Sinu Valuoni konto on kustutatud.</b>\n\nIsikuandmed, tooted ja kviitungifailid on kustutatud ning Telegrami teavitused on välja lülitatud.';
    case 'de':
      return '🗑 <b>Dein Valuon-Konto wurde gelöscht.</b>\n\nDeine persönlichen Daten, Artikel und Belegdateien wurden entfernt und Telegram-Benachrichtigungen deaktiviert.';
    case 'fr':
      return '🗑 <b>Votre compte Valuon a été supprimé.</b>\n\nVos données personnelles, articles et fichiers de reçus ont été effacés et les alertes Telegram sont désactivées.';
    case 'es':
      return '🗑 <b>Tu cuenta de Valuon ha sido eliminada.</b>\n\nTus datos personales, artículos y archivos de recibos se han borrado y las alertas de Telegram se han desactivado.';
    default:
      return '🗑 <b>Your Valuon account has been deleted.</b>\n\nYour personal data, items, and receipt files have been erased, and Telegram alerts are now disabled.';
  }
}

export function getTelegramBotStrings(rawLang: unknown): TelegramBotStrings {
  const lang = normalizeLang(rawLang, 'en');
  switch (lang) {
    case 'ru':
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon подключён</b>\n\n📱 Подтверждённый номер: <b>${ph}</b>\n🔔 Уведомления в Telegram: <b>${on ? 'Включены' : 'Отключены'}</b>\n\nНовые цифровые чеки и напоминания о гарантиях будут приходить сюда автоматически.`,
        btnOpenValuon: '🧾 Открыть Valuon',
        btnSettings: '⚙️ Настройки',
        welcomeUnlinked: '👋 Привет! Я официальный бот <b>Valuon</b>.\n\nПривяжите номер телефона, чтобы автоматически получать цифровые чеки и напоминания о гарантиях прямо в Telegram.\n\nОткройте настройки Valuon и нажмите <b>«Привязать через Telegram»</b>.',
        btnOpenSettings: '⚙️ Открыть настройки Valuon',
        linkExpired: '⏳ Ссылка для подтверждения устарела. Запросите новую в настройках Valuon.',
        linkInUse: '⏳ Эта ссылка подтверждения уже используется. Запросите новую в настройках Valuon.',
        tapToShare: '📱 Нажмите кнопку ниже, чтобы подтвердить свой номер телефона в <b>Valuon</b>.',
        btnSharePhone: '📱 Поделиться номером',
        noActiveRequest: '⏳ Активный запрос не найден или истёк. Начните заново из настроек Valuon.',
        shareOwnPhone: '⚠️ Пожалуйста, отправьте именно свой номер через кнопку ниже.',
        invalidPhone: '⚠️ Не удалось распознать формат номера. Попробуйте ещё раз.',
        phoneTaken: '⚠️ Этот номер телефона уже привязан к другому аккаунту Valuon.',
        telegramTaken: '⚠️ Этот Telegram-аккаунт уже привязан к другому аккаунту Valuon.',
        saveFailed: '❌ Не удалось сохранить номер. Попробуйте позже.',
        phoneVerified: (ph, n) => `✅ Номер <b>${ph}</b> подтверждён!${n > 0 ? `\n🧾 Привязано чеков от партнёров: <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Открыть мои чеки',
        btnReturn: '← Вернуться в Valuon',
        alertsInfo: '🔔 Теперь сюда будут приходить мгновенные уведомления о новых чеках и сроках гарантии.',
      };
    case 'et':
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon on ühendatud</b>\n\n📱 Kinnitatud number: <b>${ph}</b>\n🔔 Telegrami teavitused: <b>${on ? 'Lubatud' : 'Peatatud'}</b>\n\nUued digikviitungid ja garantiimeeldetuletused jõuavad siia automaatselt.`,
        btnOpenValuon: '🧾 Ava Valuon',
        btnSettings: '⚙️ Seaded',
        welcomeUnlinked: '👋 Tere tulemast <b>Valuoni</b>!\n\nSeo oma telefoninumber, et saada kinnitatud digikviitungeid ja garantiiteavitusi otse Telegrami.\n\nAva Valuoni seaded ja vajuta <b>«Seo Telegramiga»</b>.',
        btnOpenSettings: '⚙️ Ava Valuoni seaded',
        linkExpired: '⏳ See kinnituslink on aegunud. Telli uus Valuoni seadetest.',
        linkInUse: '⏳ See kinnituslink on juba kasutusel. Telli uus Valuoni seadetest.',
        tapToShare: '📱 Vajuta allolevat nuppu, et jagada oma telefoninumbrit <b>Valuoniga</b>.',
        btnSharePhone: '📱 Jaga telefoninumbrit',
        noActiveRequest: '⏳ Aktiivset kinnituspäringut ei leitud. Alusta uuesti Valuoni seadetest.',
        shareOwnPhone: '⚠️ Palun jaga enda telefoninumbrit alloleva nupu kaudu.',
        invalidPhone: '⚠️ Telefoninumbri vormingut ei õnnestunud lugeda. Proovi uuesti.',
        phoneTaken: '⚠️ See telefoninumber on juba seotud teise Valuoni kontoga.',
        telegramTaken: '⚠️ See Telegrami konto on juba seotud teise Valuoni kontoga.',
        saveFailed: '❌ Telefoninumbri salvestamine ebaõnnestus. Proovi hiljem uuesti.',
        phoneVerified: (ph, n) => `✅ Telefoninumber <b>${ph}</b> on kinnitatud!${n > 0 ? `\n🧾 Seotud kviitungeid: <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Ava minu kviitungid',
        btnReturn: '← Tagasi Valuoni',
        alertsInfo: '🔔 Siia tulevad nüüd kohesed teavitused uute kviitungite ja aeguvate garantiide kohta.',
      };
    case 'de':
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon verbunden</b>\n\n📱 Bestätigte Nummer: <b>${ph}</b>\n🔔 Telegram-Benachrichtigungen: <b>${on ? 'Aktiv' : 'Pausiert'}</b>\n\nNeue digitale Belege und Garantieerinnerungen kommen automatisch hier an.`,
        btnOpenValuon: '🧾 Valuon öffnen',
        btnSettings: '⚙️ Einstellungen',
        welcomeUnlinked: '👋 Willkommen bei <b>Valuon</b>!\n\nVerknüpfe deine Telefonnummer, um digitale Belege und Garantiehinweise direkt in Telegram zu erhalten.\n\nÖffne die Valuon-Einstellungen und tippe auf <b>„Über Telegram verknüpfen“</b>.',
        btnOpenSettings: '⚙️ Valuon-Einstellungen öffnen',
        linkExpired: '⏳ Dieser Bestätigungslink ist abgelaufen. Bitte fordere in den Valuon-Einstellungen einen neuen an.',
        linkInUse: '⏳ Dieser Bestätigungslink wird bereits verwendet. Bitte fordere einen neuen an.',
        tapToShare: '📱 Tippe auf die Schaltfläche unten, um deine Telefonnummer mit <b>Valuon</b> zu teilen.',
        btnSharePhone: '📱 Telefonnummer teilen',
        noActiveRequest: '⏳ Keine aktive Bestätigungsanfrage gefunden. Bitte starte erneut in den Valuon-Einstellungen.',
        shareOwnPhone: '⚠️ Bitte teile deine eigene Telefonnummer über die Schaltfläche unten.',
        invalidPhone: '⚠️ Telefonnummer konnte nicht erkannt werden. Bitte versuche es erneut.',
        phoneTaken: '⚠️ Diese Telefonnummer ist bereits mit einem anderen Valuon-Konto verknüpft.',
        telegramTaken: '⚠️ Dieses Telegram-Konto ist bereits mit einem anderen Valuon-Konto verknüpft.',
        saveFailed: '❌ Telefonnummer konnte nicht gespeichert werden. Bitte später erneut versuchen.',
        phoneVerified: (ph, n) => `✅ Nummer <b>${ph}</b> bestätigt!${n > 0 ? `\n🧾 Verknüpfte Belege: <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Meine Belege öffnen',
        btnReturn: '← Zurück zu Valuon',
        alertsInfo: '🔔 Du erhältst hier ab sofort Benachrichtigungen über neue Belege und ablaufende Garantien.',
      };
    case 'fr':
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon connecté</b>\n\n📱 Numéro vérifié : <b>${ph}</b>\n🔔 Alertes Telegram : <b>${on ? 'Activées' : 'En pause'}</b>\n\nVos nouveaux reçus numériques et rappels de garantie arriveront ici automatiquement.`,
        btnOpenValuon: '🧾 Ouvrir Valuon',
        btnSettings: '⚙️ Paramètres',
        welcomeUnlinked: '👋 Bienvenue sur <b>Valuon</b> !\n\nAssociez votre numéro de téléphone pour recevoir vos reçus numériques et alertes de garantie dans Telegram.\n\nOuvrez les paramètres Valuon et appuyez sur <b>« Associer via Telegram »</b>.',
        btnOpenSettings: '⚙️ Ouvrir les paramètres Valuon',
        linkExpired: '⏳ Ce lien de vérification a expiré. Demandez-en un nouveau dans les paramètres Valuon.',
        linkInUse: '⏳ Ce lien de vérification est déjà utilisé. Demandez-en un nouveau dans les paramètres Valuon.',
        tapToShare: '📱 Appuyez sur le bouton ci-dessous pour partager votre numéro vérifié avec <b>Valuon</b>.',
        btnSharePhone: '📱 Partager mon numéro',
        noActiveRequest: '⏳ Aucune demande de vérification active. Recommencez depuis les paramètres Valuon.',
        shareOwnPhone: '⚠️ Veuillez partager votre propre numéro avec le bouton ci-dessous.',
        invalidPhone: '⚠️ Format du numéro non reconnu. Veuillez réessayer.',
        phoneTaken: '⚠️ Ce numéro est déjà associé à un autre compte Valuon.',
        telegramTaken: '⚠️ Ce compte Telegram est déjà associé à un autre compte Valuon.',
        saveFailed: '❌ Impossible d’enregistrer votre numéro. Réessayez plus tard.',
        phoneVerified: (ph, n) => `✅ Numéro <b>${ph}</b> vérifié !${n > 0 ? `\n🧾 Reçus associés : <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Ouvrir mes reçus',
        btnReturn: '← Retour sur Valuon',
        alertsInfo: '🔔 Vous recevrez ici des alertes instantanées pour vos nouveaux reçus et garanties.',
      };
    case 'es':
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon conectado</b>\n\n📱 Teléfono verificado: <b>${ph}</b>\n🔔 Alertas de Telegram: <b>${on ? 'Activadas' : 'Pausadas'}</b>\n\nLos nuevos recibos digitales y recordatorios de garantía llegarán aquí automáticamente.`,
        btnOpenValuon: '🧾 Abrir Valuon',
        btnSettings: '⚙️ Ajustes',
        welcomeUnlinked: '👋 ¡Bienvenido a <b>Valuon</b>!\n\nVincula tu número de teléfono para recibir recibos digitales y alertas de garantía directamente en Telegram.\n\nAbre los ajustes de Valuon y pulsa <b>«Vincular con Telegram»</b>.',
        btnOpenSettings: '⚙️ Abrir ajustes de Valuon',
        linkExpired: '⏳ Este enlace de verificación ha caducado. Solicita uno nuevo en los ajustes de Valuon.',
        linkInUse: '⏳ Este enlace de verificación ya está en uso. Solicita uno nuevo en los ajustes de Valuon.',
        tapToShare: '📱 Pulsa el botón de abajo para compartir tu número verificado con <b>Valuon</b>.',
        btnSharePhone: '📱 Compartir teléfono',
        noActiveRequest: '⏳ No se encontró ninguna solicitud activa. Empieza de nuevo desde los ajustes de Valuon.',
        shareOwnPhone: '⚠️ Comparte tu propio número usando el botón de abajo.',
        invalidPhone: '⚠️ No se pudo leer el formato del número. Inténtalo de nuevo.',
        phoneTaken: '⚠️ Este número ya está vinculado a otra cuenta de Valuon.',
        telegramTaken: '⚠️ Esta cuenta de Telegram ya está vinculada a otra cuenta de Valuon.',
        saveFailed: '❌ No se pudo guardar tu número. Inténtalo más tarde.',
        phoneVerified: (ph, n) => `✅ ¡Teléfono <b>${ph}</b> verificado!${n > 0 ? `\n🧾 Recibos vinculados: <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Abrir mis recibos',
        btnReturn: '← Volver a Valuon',
        alertsInfo: '🔔 También recibirás alertas instantáneas aquí sobre nuevos recibos y garantías.',
      };
    default:
      return {
        statusConnected: (ph, on) => `✅ <b>Valuon connected</b>\n\n📱 Verified phone: <b>${ph}</b>\n🔔 Telegram alerts: <b>${on ? 'Enabled' : 'Paused'}</b>\n\nNew digital receipts and warranty reminders will arrive here automatically.`,
        btnOpenValuon: '🧾 Open Valuon',
        btnSettings: '⚙️ Settings',
        welcomeUnlinked: '👋 Welcome to <b>Valuon</b>!\n\nLink your phone number to receive verified digital receipts and warranty alerts directly in Telegram.\n\nOpen Valuon Settings and tap <b>«Link via Telegram»</b>.',
        btnOpenSettings: '⚙️ Open Valuon Settings',
        linkExpired: '⏳ This verification link has expired. Please request a new one in Valuon Settings.',
        linkInUse: '⏳ This verification link is already in use. Please request a new one in Valuon Settings.',
        tapToShare: '📱 Tap the button below to share your verified phone number with <b>Valuon</b>.',
        btnSharePhone: '📱 Share phone number',
        noActiveRequest: '⏳ No active verification request found. Please start again from Valuon Settings.',
        shareOwnPhone: '⚠️ Please share your own phone number using the button below.',
        invalidPhone: '⚠️ Could not read phone number format. Please try again.',
        phoneTaken: '⚠️ This phone number is already linked to another Valuon account.',
        telegramTaken: '⚠️ This Telegram account is already linked to another Valuon account.',
        saveFailed: '❌ Failed to save your phone number. Please try again later.',
        phoneVerified: (ph, n) => `✅ Phone <b>${ph}</b> is verified!${n > 0 ? `\n🧾 Linked pending receipts: <b>${n}</b>` : ''}`,
        btnOpenReceipts: '🧾 Open my receipts',
        btnReturn: '← Return to Valuon',
        alertsInfo: '🔔 You will also receive instant alerts here about new receipts and expiring warranties.',
      };
  }
}
