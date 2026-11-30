import { api } from "./client";
import type {
  CreateDriverInput,
  CreateStaffBookingInput,
  CreateVehicleInput,
  DriverRecord,
  ResourceStatus,
  StaffAvailabilityResult,
  StaffCreatedBooking,
  StaffManagedBooking,
  VehicleCategory,
  VehicleRecord,
} from "../types";

export const vehiclesApi = {
  list(signal?: AbortSignal) {
    return api<{ vehicles: VehicleRecord[] }>("/staff/vehicles", { signal });
  },
  get(id: number, signal?: AbortSignal) {
    return api<{ vehicle: VehicleRecord }>(`/staff/vehicles/${id}`, { signal });
  },
  create(body: CreateVehicleInput) {
    return api<{ vehicle: VehicleRecord }>("/staff/vehicles", { method: "POST", body });
  },
  updateStatus(id: number, status: ResourceStatus) {
    return api<{ vehicle: VehicleRecord }>(`/staff/vehicles/${id}/status`, {
      method: "PATCH",
      body: { status },
    });
  },
};

export const driversApi = {
  list(signal?: AbortSignal) {
    return api<{ drivers: DriverRecord[] }>("/staff/drivers", { signal });
  },
  get(id: number, signal?: AbortSignal) {
    return api<{ driver: DriverRecord }>(`/staff/drivers/${id}`, { signal });
  },
  create(body: CreateDriverInput) {
    return api<{ driver: DriverRecord }>("/staff/drivers", { method: "POST", body });
  },
  updateStatus(id: number, status: ResourceStatus) {
    return api<{ driver: DriverRecord }>(`/staff/drivers/${id}/status`, {
      method: "PATCH",
      body: { status },
    });
  },
};

export const availabilityApi = {
  check(
    params: {
      journeyDate: string;
      journeyTime: string;
      passengerCount: number;
      vehicleSize?: VehicleCategory | "";
      pickupLocation?: string;
      destination?: string;
      pickupLat?: number | null;
      pickupLng?: number | null;
      destinationLat?: number | null;
      destinationLng?: number | null;
    },
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams({
      journeyDate: params.journeyDate,
      journeyTime: params.journeyTime,
      passengerCount: String(params.passengerCount),
    });
    if (params.vehicleSize) qs.set("vehicleSize", params.vehicleSize);
    if (params.pickupLocation) qs.set("pickupLocation", params.pickupLocation);
    if (params.destination) qs.set("destination", params.destination);
    if (typeof params.pickupLat === "number") qs.set("pickupLat", String(params.pickupLat));
    if (typeof params.pickupLng === "number") qs.set("pickupLng", String(params.pickupLng));
    if (typeof params.destinationLat === "number") qs.set("destinationLat", String(params.destinationLat));
    if (typeof params.destinationLng === "number") qs.set("destinationLng", String(params.destinationLng));
    return api<StaffAvailabilityResult>(`/staff/availability?${qs.toString()}`, { signal });
  },
};

export const staffBookingsApi = {
  list(
    params?: { q?: string; channel?: string; status?: string; journeyStatus?: string },
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set("q", params.q.trim());
    if (params?.channel) qs.set("channel", params.channel);
    if (params?.status) qs.set("status", params.status);
    if (params?.journeyStatus) qs.set("journeyStatus", params.journeyStatus);
    const query = qs.toString();
    return api<{ bookings: StaffManagedBooking[] }>(`/staff/bookings${query ? `?${query}` : ""}`, { signal });
  },
  get(bookingRef: string, signal?: AbortSignal) {
    return api<{ booking: StaffManagedBooking }>(`/staff/bookings/${encodeURIComponent(bookingRef)}`, { signal });
  },
  create(body: CreateStaffBookingInput) {
    return api<{ booking: StaffCreatedBooking }>("/staff/bookings", {
      method: "POST",
      body,
    });
  },
  complete(bookingRef: string) {
    return api<{
      booking: {
        bookingRef: string;
        status: "SAVED" | "PAID";
        journeyStatus: "COMPLETED";
        completedAt: string;
        completedByStaffId: number;
      };
    }>(`/staff/bookings/${encodeURIComponent(bookingRef)}/complete`, {
      method: "POST",
    });
  },
  recordPayment(bookingRef: string, method?: "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER") {
    return api<{ booking: StaffCreatedBooking }>(
      `/staff/bookings/${encodeURIComponent(bookingRef)}/record-payment`,
      {
        method: "POST",
        body: method ? { method } : {},
      },
    );
  },
  sendDriverArrivalNotification(bookingRef: string) {
    return api<{
      notification: {
        bookingRef: string;
        driverArrivalNotifiedAt: string;
        smsEnabled: boolean;
        smsTargetPhone: string | null;
        estimatedArrival: string;
        channelLabel: string;
        vehicle: { make: string; model: string; colour: string; registrationNumber: string };
        message: string;
      };
    }>(`/staff/bookings/${encodeURIComponent(bookingRef)}/driver-arrival-notification`, {
      method: "POST",
    });
  },
};
