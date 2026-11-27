export type RpcResult = { result: string; [k: string]: unknown }

const STATUS: Record<string, number> = {
  ok: 200, duplicate_event: 200, already_linked: 200, already_exists: 200,
  not_found: 404, person_not_found: 404, booking_not_found: 404, contact_not_found: 404, unknown_booking_type: 404,
  invalid_transition: 409, slot_taken: 409, change_in_flight: 409, nothing_pending: 409, payment_required: 409,
  owned_by_other_person: 409, already_merged: 409, already_closed: 409, last_identifier: 409,
  too_soon: 422, too_far: 422, outside_hours: 422, invalid_identifier: 422, invalid_timezone: 422,
  invalid_expiry: 422, invalid_status: 422, same_person: 422, invalid_username: 422,
}
export function httpStatusFor(result: string): number {
  return STATUS[result] ?? 422
}

