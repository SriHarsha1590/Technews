import type { MongoClient } from 'mongodb';
import { PUBLISHER_HEALTH_COLLECTION, type PublisherHealth, type PublisherHealthDoc } from '@technews/shared';

export function mongoPublisherHealth(client: MongoClient, dbName: string) {
  const publishers = client.db(dbName).collection<PublisherHealthDoc>(PUBLISHER_HEALTH_COLLECTION);
  return async (): Promise<PublisherHealth[]> => (await publishers.find().sort({ name: 1, _id: 1 }).toArray()).map((publisher) => ({
    id: publisher._id,
    name: publisher.name,
    lastSuccessAt: publisher.lastSuccessAt?.toISOString() ?? null,
    lastNewArticleAt: publisher.lastNewArticleAt?.toISOString() ?? null,
    lastFailureAt: publisher.lastFailureAt?.toISOString() ?? null,
    failedScheduledChecks: publisher.failedScheduledChecks ?? 0,
  }));
}

export function publisherHealthMetrics(publishers: PublisherHealth[]): string {
  return [
    '# TYPE technews_publisher_failed_scheduled_checks gauge',
    ...publishers.map(({ id, failedScheduledChecks }) => {
      const publisher = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
      return `technews_publisher_failed_scheduled_checks{publisher="${publisher}"} ${failedScheduledChecks ?? 0}`;
    }),
  ].join('\n') + '\n';
}
