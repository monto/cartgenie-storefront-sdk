---
name: cartgenie-headless-smoke-test
description: Diagnose a CartGenie Headless storefront from its project. Verify the Storefront API connection, cart, checkout, order creation, and configured order webhooks and purchase events.
---

# CartGenie Headless storefront health

Use the storefront code to find its CartGenie integration and its real purchase path. Exercise that path in the running storefront using its own controls and routes. Follow the [SDK documentation](https://github.com/monto/cartgenie-storefront-sdk/blob/main/README.md) and [Storefront API contract](https://github.com/monto/cartgenie-storefront-sdk/blob/main/docs/storefront-api.md).

Confirm the intended store, test payment mode and authorization before submitting an order. Confirm the test destination before triggering a webhook or analytics event. Use synthetic customer data. For a direct purchase, inspect its actual inputs and mark only the absent steps **Not applicable**. If that action would submit an order outside confirmed, authorized test mode, stop before taking it and mark submission and order creation **Not verified**.

## Connection and cart

- [ ] **Connection.** If the project supports a production build, build and run it in a test environment using the project's documented commands and test configuration. Run the storefront checks against that build when available. Report build or startup failures separately. If you cannot run the build in a test environment, mark production-build verification **Not verified** and continue with the storefront checks available in the test environment.

  Observe a real storefront request that returns data for the intended CartGenie store. Check that the storefront uses that data. For server-side calls, use the response or an accessible server trace.
- [ ] **Add to cart.** Where the flow has a cart, add an item through the shopper controls. Match the product or variant and quantity in the request, response and visible cart.
- [ ] **Edit the cart.** If quantity editing or removal is offered, exercise each supported action and record its result separately. Check that the CartGenie response and the visible cart agree.

## Checkout and order

- [ ] **Open checkout.** Continue through the shopper's actual flow. Verify the selected items and quantities, and match the displayed currency and totals to the CartGenie response. Where the flow reuses an existing cart, confirm its identity carries through.
- [ ] **Contact and address.** If collected, enter test details and confirm they reach checkout. When a required field is rejected, check that the storefront shows the reason and lets the shopper correct it.
- [ ] **Delivery.** When delivery is required, check that the available choices come from CartGenie and that the selected option is sent back. Compare the displayed total after selection with the fresh response.
- [ ] **Payment selection.** Check the available methods for the current cart and environment. The shopper's choice goes into the corresponding checkout flow.
- [ ] **Submit a test order.** In the authorized test environment, submit through the shopper interface. Check that the storefront handles the actual response, including confirmation, redirect or pending status where applicable. Dummy covers the basic test path. Use a confirmed provider sandbox for any other authorized payment method.
- [ ] **Verify order creation.** Use an accessible CartGenie record to confirm one order with the expected items, amount and status. When CartGenie supplies the order identifier, match it to the storefront confirmation. Record order creation separately from payment capture.
- [ ] **Decline or cancellation.** When the test method can safely produce a decline or cancellation, check that the storefront communicates the outcome and does not present the order as paid. Verify the next action against the actual cart and payment state.

  If checkout offers a retry after a decline, check that the cart, selected delivery option when applicable, and current total carry through. Retry through the storefront with an authorized test payment that can succeed. Confirm that a single order results with the expected payment status.

Use the successful retry for the test submission and order-creation checks when possible. Respect the authorized order count. Verify order state before retrying an ambiguous submission. Reuse the idempotency key for a retry of the same attempt where supported.

## Configured events

- [ ] **Order webhook.** If the integration expects an order webhook, correlate the authorized test order with the event at the test receiver. Record the observed stages individually, including dispatch, HTTP acceptance and handler processing.
- [ ] **Purchase event.** If purchase tracking is configured, check that the storefront emits the event for the test order at the integration's expected trigger. Confirm arrival at the analytics provider separately when evidence is available.

## Report the observed failure boundary

Use the CartGenie response to check what the storefront shows and submits. Leave pricing, tax, shipping and discount rule calculations to CartGenie tests.

For a failure, record the shopper action, method and path, relevant non-sensitive request and response fields, and visible result. A contract discrepancy in the request or a UI discrepancy with a valid response points to the storefront. A contract-compliant request with a documented incorrect result points to the CartGenie boundary. For payment, webhook or analytics failures, record the last confirmed handoff and its evidence. An expected validation or decline response is an observed outcome. Leave the cause unknown when the evidence cannot locate it.

Report each scenario as **Passed**, **Failed**, **Not applicable** (the step is not part of the flow) or **Not verified** (the evidence or authorized test mode is unavailable). When an earlier result blocks a later check, record the dependency under the later check. Keep credential values and customer data out of the report.
