import type { Channel, ConfirmChannel, Message, Options } from 'amqplib';

export const exchange = 'ticketflow.events';
export const route = 'booking.confirmed.v1';
export const queue = 'notifications.v1';
export const deadLetters = 'notifications.v1.dlq';
const retryDelays = [1000, 3000, 9000];
export const retryQueues = retryDelays.map((_, index) => `${queue}.retry.${index + 1}`);

export async function assertNotificationTopology(channel: Channel) {
  await channel.assertExchange(exchange, 'direct', { durable: true });
  await channel.assertQueue(queue, { durable: true, arguments: {
    'x-queue-type': 'quorum', 'x-delivery-limit': -1,
  } });
  await channel.bindQueue(queue, exchange, route);
  await channel.assertQueue(deadLetters, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  for (const [index, retry] of retryQueues.entries()) {
    await channel.assertQueue(retry, { durable: true, arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': retryDelays[index],
      'x-dead-letter-exchange': exchange,
      'x-dead-letter-routing-key': route,
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    } });
  }
}

export class PublishFailure extends Error {
  constructor(readonly kind: 'UNROUTABLE' | 'CONFIRM_LOST') {
    super(kind);
  }
}

// Each channel has at most one in-flight publish. RabbitMQ sends basic.return
// before acknowledging an unroutable mandatory publish.
export function publishConfirmed(
  channel: ConfirmChannel, target: string, key: string, body: Buffer,
  options: Options.Publish & { messageId: string },
): Promise<void> {
  return new Promise((resolve, reject) => {
    let returned = false;
    const onReturn = (message: Message) => {
      if (message.properties.messageId === options.messageId) returned = true;
    };
    const onClose = () => finish(new PublishFailure('CONFIRM_LOST'));
    const timer = setTimeout(onClose, 4000);
    function finish(error?: PublishFailure) {
      clearTimeout(timer);
      channel.off('return', onReturn);
      channel.off('close', onClose);
      if (error) reject(error);
      else resolve();
    }
    channel.on('return', onReturn);
    channel.once('close', onClose);
    try {
      channel.publish(target, key, body, { ...options, mandatory: true, persistent: true }, error => {
        if (error) finish(new PublishFailure('CONFIRM_LOST'));
        else if (returned) finish(new PublishFailure('UNROUTABLE'));
        else finish();
      });
    } catch {
      finish(new PublishFailure('CONFIRM_LOST'));
    }
  });
}
