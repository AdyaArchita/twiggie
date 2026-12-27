const explicitConfirmations = new Set([
  "yes",
  "yes please",
  "yes, please",
  "confirm",
  "confirm order",
  "place order",
  "go ahead",
]);

export class GenieOrderConsentError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = 409;
  }
}

function normalizeIdentifier(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

function isExplicitConfirmation(message) {
  return typeof message === "string"
    && explicitConfirmations.has(message.trim().toLowerCase());
}

export function createGenieOrderGate({ placeOrder }) {
  if (typeof placeOrder !== "function") {
    throw new TypeError("A placeOrder function is required.");
  }

  const pendingPreviews = new Map();

  return {
    recordPreview({ conversationId, confirmationId, assistantTurn }) {
      const conversation = normalizeIdentifier(conversationId, "conversationId");
      const confirmation = normalizeIdentifier(confirmationId, "confirmationId");
      if (!Number.isSafeInteger(assistantTurn) || assistantTurn < 0) {
        throw new TypeError("assistantTurn must be a non-negative integer.");
      }
      pendingPreviews.set(conversation, {
        confirmationId: confirmation,
        assistantTurn,
        consentTurn: null,
      });
    },

    observeUserTurn({ conversationId, userMessage, userRole, userTurn }) {
      const conversation = normalizeIdentifier(conversationId, "conversationId");
      const pending = pendingPreviews.get(conversation);
      if (!pending || userRole !== "user" || !Number.isSafeInteger(userTurn)) {
        return false;
      }
      if (userTurn <= pending.assistantTurn) {
        return false;
      }
      if (!isExplicitConfirmation(userMessage)) {
        pendingPreviews.delete(conversation);
        return false;
      }
      pending.consentTurn = userTurn;
      return true;
    },

    invalidatePreview(conversationId) {
      const conversation = normalizeIdentifier(conversationId, "conversationId");
      pendingPreviews.delete(conversation);
    },

    async placeOrder({
      conversationId,
      confirmationId,
      idempotencyKey,
      userMessage,
      userRole,
      userTurn,
    }) {
      const conversation = normalizeIdentifier(conversationId, "conversationId");
      const pending = pendingPreviews.get(conversation);
      if (!pending) {
        throw new GenieOrderConsentError(
          "preview_required",
          "Create and show an order preview before placing an order.",
        );
      }
      if (confirmationId !== pending.confirmationId) {
        throw new GenieOrderConsentError(
          "confirmation_mismatch",
          "The confirmation id does not match the current preview.",
        );
      }
      if (
        !Number.isSafeInteger(userTurn)
        || pending.consentTurn !== userTurn
        || userRole !== "user"
        || !isExplicitConfirmation(userMessage)
      ) {
        throw new GenieOrderConsentError(
          "user_confirmation_required",
          "Wait for an explicit yes in a later user turn before placing the order.",
        );
      }

      try {
        const result = await placeOrder({
          confirmation_id: pending.confirmationId,
          idempotency_key: normalizeIdentifier(idempotencyKey, "idempotencyKey"),
        });
        pendingPreviews.delete(conversation);
        return result;
      } catch (error) {
        pending.consentTurn = null;
        throw error;
      }
    },
  };
}
