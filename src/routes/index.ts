import { Router } from "express";
import { asyncHandler } from "../http/asyncHandler";
import { rateLimit } from "../middleware/rateLimit";
import { requireAdmin } from "../middleware/requireAdmin";
import authRoutes from "./authRoutes";
import { daySlots, monthAvailability } from "../services/availability";
import {
  approveBooking,
  assignPhotographer,
  createPublicBooking,
  getBooking,
  listBookings,
  listCalendarEvents,
  setBookingStatus,
} from "../services/bookings";
import { getClient, listClients } from "../services/clients";
import {
  getNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
  notificationSummary,
  retryNotification,
} from "../services/notifications";
import { overviewMetrics, recentBookings, upcomingSessions } from "../services/overview";
import {
  getPayment,
  listPayments,
  markDepositReceived,
  paymentSummary,
  rejectPayment,
} from "../services/payments";
import {
  createPhotographer,
  getPhotographer,
  listPhotographers,
  updatePhotographer,
} from "../services/photographers";
import { getStudioSettings, saveStudioSettings, toPublishedSettings } from "../services/studioSettings";
import { sendContactEnquiry } from "../services/contact";
import {
  readProofFile,
  releaseExpiredHold,
  savePaymentProof,
} from "../services/paymentProof";

const router = Router();

router.post(
  "/bookings",
  rateLimit({
    name: "booking-create",
    windowMs: 15 * 60 * 1000,
    max: 8,
    message: "Too many booking requests. Please wait a few minutes and try again.",
  }),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createPublicBooking(req.body));
  }),
);
router.post(
  "/bookings/:reference/proof",
  rateLimit({
    name: "booking-proof",
    windowMs: 15 * 60 * 1000,
    max: 12,
    message: "Too many proof uploads. Please wait a few minutes and try again.",
  }),
  asyncHandler(async (req, res) => {
    res.status(201).json(
      await savePaymentProof({
        reference: String(req.params.reference),
        token: String(req.body?.token ?? ""),
        fileName: String(req.body?.fileName ?? ""),
        mimeType: String(req.body?.mimeType ?? ""),
        dataBase64: String(req.body?.dataBase64 ?? ""),
      }),
    );
  }),
);
router.post(
  "/bookings/:reference/expire",
  rateLimit({
    name: "booking-expire",
    windowMs: 15 * 60 * 1000,
    max: 30,
  }),
  asyncHandler(async (req, res) => {
    res.json(
      await releaseExpiredHold({
        reference: String(req.params.reference),
        token: String(req.body?.token ?? ""),
      }),
    );
  }),
);

router.get(
  "/availability",
  asyncHandler(async (req, res) => {
    res.json(
      await monthAvailability(String(req.query.month ?? ""), String(req.query.packageId ?? "")),
    );
  }),
);
router.get(
  "/availability/slots",
  asyncHandler(async (req, res) => {
    res.json(
      await daySlots(String(req.query.date ?? ""), String(req.query.packageId ?? "")),
    );
  }),
);

router.post(
  "/contact",
  rateLimit({
    name: "contact",
    windowMs: 15 * 60 * 1000,
    max: 6,
    message: "Too many enquiries. Please wait a few minutes or message us on WhatsApp.",
  }),
  asyncHandler(async (req, res) => {
    res.status(201).json(await sendContactEnquiry(req.body));
  }),
);

router.use("/auth", authRoutes);
router.use("/admin", requireAdmin);
router.use("/dashboard", requireAdmin);

router.get(
  "/admin/bookings",
  asyncHandler(async (req, res) => {
    res.json(await listBookings(req.query as Record<string, unknown>));
  }),
);
router.get(
  "/admin/bookings/:id/proof",
  asyncHandler(async (req, res) => {
    const proof = await readProofFile(String(req.params.id));
    res.setHeader("Content-Type", proof.mimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${proof.fileName.replace(/"/g, "")}"`,
    );
    res.send(proof.data);
  }),
);
router.get(
  "/admin/bookings/:id",
  asyncHandler(async (req, res) => {
    res.json(await getBooking(String(req.params.id)));
  }),
);
router.post(
  "/admin/bookings/:id/deposit-received",
  asyncHandler(async (req, res) => {
    res.json(await markDepositReceived(String(req.params.id)));
  }),
);
router.post(
  "/admin/bookings/:id/approve",
  asyncHandler(async (req, res) => {
    res.json(await approveBooking(String(req.params.id)));
  }),
);
router.post(
  "/admin/bookings/:id/reject",
  asyncHandler(async (req, res) => {
    res.json(await setBookingStatus(String(req.params.id), "rejected"));
  }),
);
router.post(
  "/admin/bookings/:id/cancel",
  asyncHandler(async (req, res) => {
    res.json(await setBookingStatus(String(req.params.id), "cancelled"));
  }),
);
router.post(
  "/admin/bookings/:id/assign-photographer",
  asyncHandler(async (req, res) => {
    res.json(
      await assignPhotographer(String(req.params.id), String(req.body?.photographerId ?? "")),
    );
  }),
);

router.get(
  "/dashboard/overview",
  asyncHandler(async (_req, res) => {
    res.json(await overviewMetrics());
  }),
);
router.get(
  "/dashboard/overview/recent-bookings",
  asyncHandler(async (_req, res) => {
    res.json(await recentBookings());
  }),
);
router.get(
  "/dashboard/overview/upcoming-sessions",
  asyncHandler(async (_req, res) => {
    res.json(await upcomingSessions());
  }),
);

router.get(
  "/admin/calendar/events",
  asyncHandler(async (req, res) => {
    res.json(await listCalendarEvents(req.query as Record<string, unknown>));
  }),
);

router.get(
  "/admin/clients",
  asyncHandler(async (req, res) => {
    res.json(await listClients(req.query as Record<string, unknown>));
  }),
);
router.get(
  "/admin/clients/:id",
  asyncHandler(async (req, res) => {
    res.json(await getClient(String(req.params.id)));
  }),
);

router.post(
  "/admin/photographers",
  asyncHandler(async (req, res) => {
    res.status(201).json(await createPhotographer(req.body));
  }),
);
router.get(
  "/admin/photographers",
  asyncHandler(async (req, res) => {
    res.json(await listPhotographers(req.query as Record<string, unknown>));
  }),
);
router.patch(
  "/admin/photographers/:id",
  asyncHandler(async (req, res) => {
    res.json(await updatePhotographer(String(req.params.id), req.body));
  }),
);
router.get(
  "/admin/photographers/:id",
  asyncHandler(async (req, res) => {
    res.json(await getPhotographer(String(req.params.id)));
  }),
);

router.get(
  "/admin/settings",
  asyncHandler(async (_req, res) => {
    res.json(toPublishedSettings(await getStudioSettings()));
  }),
);
router.put(
  "/admin/settings",
  asyncHandler(async (req, res) => {
    res.json(await saveStudioSettings(req.body));
  }),
);

router.get(
  "/admin/payments/summary",
  asyncHandler(async (_req, res) => {
    res.json(await paymentSummary());
  }),
);
router.get(
  "/admin/payments",
  asyncHandler(async (req, res) => {
    res.json(await listPayments(req.query as Record<string, unknown>));
  }),
);
router.post(
  "/admin/payments/:id/reject",
  asyncHandler(async (req, res) => {
    res.json(await rejectPayment(String(req.params.id)));
  }),
);
router.get(
  "/admin/payments/:id",
  asyncHandler(async (req, res) => {
    res.json(await getPayment(String(req.params.id)));
  }),
);

router.post(
  "/admin/notifications/read-all",
  asyncHandler(async (_req, res) => {
    res.json(await markAllNotificationsRead());
  }),
);
router.post(
  "/admin/notifications/:id/read",
  asyncHandler(async (req, res) => {
    res.json(await markNotificationRead(String(req.params.id)));
  }),
);
router.post(
  "/admin/notifications/:id/unread",
  asyncHandler(async (req, res) => {
    res.json(await markNotificationUnread(String(req.params.id)));
  }),
);
router.post(
  "/admin/notifications/:id/retry",
  asyncHandler(async (req, res) => {
    res.json(await retryNotification(String(req.params.id)));
  }),
);

router.get(
  "/admin/notifications/summary",
  asyncHandler(async (_req, res) => {
    res.json(await notificationSummary());
  }),
);
router.get(
  "/admin/notifications",
  asyncHandler(async (req, res) => {
    res.json(await listNotifications(req.query as Record<string, unknown>));
  }),
);
router.get(
  "/admin/notifications/:id",
  asyncHandler(async (req, res) => {
    res.json(await getNotification(String(req.params.id)));
  }),
);

export default router;
