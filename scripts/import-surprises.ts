import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../src/app.module';
import {
  SurpriseChallenge,
  SurpriseChallengeDocument,
  SurpriseStatus,
} from '../src/game/schemas/surprise-challenge.schema';

/** Replaces all surprise challenges with scripts/surprise.json (refuses once the event has started). */
async function importSurprises() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const model = app.get<Model<SurpriseChallengeDocument>>(
    getModelToken(SurpriseChallenge.name),
  );

  const data = JSON.parse(
    readFileSync(join(process.cwd(), 'scripts', 'surprise.json'), 'utf-8'),
  );

  const started = await model.countDocuments({ status: { $ne: SurpriseStatus.OPEN } });
  if (started > 0) {
    console.error('❌ Surprise event already started (some challenges are assigned). Reset the game first.');
    await app.close();
    process.exit(1);
  }

  await model.deleteMany({});
  await model.insertMany(data.surprises);
  console.log(`✅ Imported ${data.surprises.length} surprise challenges`);

  await app.close();
  process.exit(0);
}

importSurprises().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
