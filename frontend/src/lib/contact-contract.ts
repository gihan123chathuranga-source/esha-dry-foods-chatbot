import type { Contact } from '@prisma/client';

export function serializeContact(contact: Contact) {
  return {
    id: contact.id,
    name: contact.name,
    phone: contact.phone,
    email: contact.email,
    tags: contact.tags,
    custom_fields: contact.customFields,
    opt_in_status: contact.optInStatus,
    opt_in_source: contact.optInSource,
    opt_in_at: contact.optInAt,
    opt_out_at: contact.optOutAt,
    blacklisted: contact.blacklisted,
    blacklist_reason: contact.blacklistReason,
    notes: contact.notes,
    created_at: contact.createdAt,
    updated_at: contact.updatedAt
  };
}
