const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');
const mailer = require('../utils/mailer');
const socket = require('./socketNotificationService');

// Bell + socket + email for purchase requests, same channels as QT approvals.
const PURCHASE_REQUEST_MODULE = 'purchase_request';
const EVENTS = Object.freeze({
  pending: 'request_pending',
  completed: 'request_completed',
  rejected: 'request_rejected',
});
const LEGACY_NEON_ADMIN_IDENTITY = 'sureerat janhom';

const normalize = value => String(value || '').trim().toLowerCase();
const escapeHtml = value => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const docLabel = doc => doc.documentNo || 'ใบขอจัดซื้อ';
const buildLink = doc => `/purchase-requests/${doc._id}`;
const frontendBaseUrl = doc => (doc.company === 'OPTX'
  ? process.env.FRONTEND_URL_OPTX || 'https://optxfi.com'
  : process.env.FRONTEND_URL_NEON || 'https://neonworksfi.com').replace(/\/+$/, '');

const currentStep = doc => (['Pending', 'Approved'].includes(doc.status)
  ? doc.approvalSteps.find(step => step.status === 'Pending') || null
  : null);

const usernameById = async id => {
  if (!id || !mongoose.isValidObjectId(String(id))) return '';
  const user = await User.findById(id).select('username').lean();
  return normalize(user?.username);
};

// QT steps carry the approver email; NEONWORKS Natorn/admin steps are bound by userId.
const stepRecipient = async step => {
  if (!step) return '';
  if (normalize(step.approver)) return normalize(step.approver);
  if (step.userId) return usernameById(step.userId);
  if (normalize(step.identityName).replace(/\s+/g, ' ') === LEGACY_NEON_ADMIN_IDENTITY) {
    return usernameById(String(process.env.PURCHASE_REQUEST_ADMIN_USER_ID || '').trim());
  }
  return '';
};

const createNotification = async ({ doc, user, title, message, event, actor }) => {
  const recipient = normalize(user);
  if (!recipient) return null;
  const created = await Notification.create({
    user: recipient, title, message, link: buildLink(doc), type: 'approval',
    module: PURCHASE_REQUEST_MODULE, event, entityId: doc._id,
    createdBy: normalize(actor) || 'system', createdAt: new Date(),
  });
  await socket.sendSocketNotification(recipient, title, message);
  return created;
};

const buildApprovalEmail = (doc, detailUrl) => {
  const isOptx = doc.company === 'OPTX';
  const brandName = isOptx ? 'OPTX FINANCE' : 'NEON FINANCE';
  const accentColor = isOptx ? '#f59e0b' : '#ec4899';
  const items = (doc.items || []).map(item => `${escapeHtml(item.description)} x ${escapeHtml(item.quantity)}`).join('<br>') || '-';
  const html = `
    <div style="margin:0;padding:32px 16px;background:#f3f4f6;font-family:Arial,sans-serif;color:#1f2937;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 12px 30px rgba(31,41,55,.12);">
        <div style="padding:28px 32px;background:#1f2937;color:#ffffff;">
          <div style="font-size:12px;letter-spacing:1.2px;color:${accentColor};font-weight:700;">${brandName}</div>
          <h1 style="margin:10px 0 0;font-size:24px;line-height:1.3;">Purchase Request Ready for Your Approval</h1>
        </div>
        <div style="padding:30px 32px;">
          <p style="margin:0 0 18px;font-size:16px;line-height:1.6;">Please review and approve the purchase request below.</p>
          <div style="padding:18px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:12px;">
            <div style="font-size:13px;color:#6b7280;margin-bottom:5px;">Document No.</div>
            <div style="font-size:18px;font-weight:700;color:#111827;margin-bottom:14px;">${escapeHtml(doc.documentNo || '-')}</div>
            <div style="font-size:13px;color:#6b7280;margin-bottom:5px;">Prepared by</div>
            <div style="font-size:15px;color:#111827;margin-bottom:14px;">${escapeHtml(doc.preparedBy || '-')}</div>
            <div style="font-size:13px;color:#6b7280;margin-bottom:5px;">Urgency</div>
            <div style="font-size:15px;color:#111827;margin-bottom:14px;">${escapeHtml(doc.urgency || '-')}</div>
            <div style="font-size:13px;color:#6b7280;margin-bottom:5px;">Items</div>
            <div style="font-size:15px;color:#111827;">${items}</div>
          </div>
          <div style="margin-top:28px;text-align:center;">
            <a href="${escapeHtml(detailUrl)}" target="_blank" style="display:inline-block;padding:13px 22px;background:${accentColor};color:#ffffff;border-radius:8px;text-decoration:none;font-size:15px;font-weight:700;">Review purchase request</a>
          </div>
          <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">This link requires you to sign in with the account assigned to this approval step.</p>
        </div>
      </div>
    </div>`;
  return {
    subject: `${brandName}: Approval required for ${doc.documentNo || 'purchase request'}`,
    html,
    text: `Purchase Request Ready for Your Approval\n${doc.documentNo || '-'}\n${doc.preparedBy || '-'}\nReview: ${detailUrl}`,
  };
};

// Notification failures are logged and never fail a saved purchase request.
const runSafely = async (label, task) => {
  try { return await task(); } catch (error) {
    console.error(`Purchase request notification error (${label}):`, error);
    return null;
  }
};

const notifyCurrentApprover = async (doc, actor) => {
  const recipient = await stepRecipient(currentStep(doc));
  if (!recipient) return null;
  const message = `${docLabel(doc)} ของ ${doc.preparedBy} รอการอนุมัติจากคุณ`;
  await createNotification({ doc, user: recipient, title: '📩 ใบขอจัดซื้อรออนุมัติ', message, event: EVENTS.pending, actor });
  await runSafely('email', () => mailer.sendMail({ to: recipient, ...buildApprovalEmail(doc, `${frontendBaseUrl(doc)}${buildLink(doc)}`) }));
  return recipient;
};

// The person who just acted (or a cancelled request) no longer needs "waiting for you".
const markPendingAsRead = (doc, user) => Notification.updateMany(
  {
    module: PURCHASE_REQUEST_MODULE, entityId: doc._id, event: EVENTS.pending, isRead: false,
    ...(user ? { user: normalize(user) } : {}),
  },
  { $set: { isRead: true, readAt: new Date() } },
);

const notifySubmitted = (doc, actor) => runSafely('submitted', () => notifyCurrentApprover(doc, actor?.username));

const notifyActed = (doc, actor) => runSafely('acted', async () => {
  await markPendingAsRead(doc, actor?.username);
  const actorName = normalize(actor?.username);
  if (doc.status === 'Rejected') {
    const reason = doc.approvalSteps.find(step => step.status === 'Rejected')?.reason || '-';
    return createNotification({
      doc, user: await usernameById(doc.createdByUser), title: '❌ ใบขอจัดซื้อถูก Reject',
      message: `${docLabel(doc)} ถูก Reject โดย ${actorName} เหตุผล: ${reason}`, event: EVENTS.rejected, actor: actorName,
    });
  }
  if (doc.status === 'Completed') {
    return createNotification({
      doc, user: await usernameById(doc.createdByUser), title: '✅ ใบขอจัดซื้อดำเนินการเสร็จแล้ว',
      message: `${docLabel(doc)} ผ่านการอนุมัติครบทุกขั้นแล้ว`, event: EVENTS.completed, actor: actorName,
    });
  }
  return notifyCurrentApprover(doc, actorName);
});

const notifyCancelled = doc => runSafely('cancelled', () => markPendingAsRead(doc));

module.exports = {
  PURCHASE_REQUEST_MODULE, EVENTS, stepRecipient, notifySubmitted, notifyActed, notifyCancelled,
};
