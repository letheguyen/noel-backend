import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { GameController } from "./game.controller";
import { GameService } from "./game.service";
import { GameAction, GameActionSchema } from "./schemas/game-action.schema";
import {
  SurpriseChallenge,
  SurpriseChallengeSchema,
} from "./schemas/surprise-challenge.schema";
import { Member, MemberSchema } from "../members/schemas/member.schema";
import { Task, TaskSchema } from "../tasks/schemas/task.schema";
import { Result, ResultSchema } from "../results/schemas/result.schema";
import { MembersModule } from "../members/members.module";
import { AuthModule } from "../auth/auth.module";
import { SystemModule } from "../system/system.module";
import { ResultsModule } from "../results/results.module";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: GameAction.name, schema: GameActionSchema },
      { name: SurpriseChallenge.name, schema: SurpriseChallengeSchema },
      { name: Member.name, schema: MemberSchema },
      { name: Task.name, schema: TaskSchema },
      { name: Result.name, schema: ResultSchema },
    ]),
    MembersModule,
    AuthModule,
    SystemModule,
    ResultsModule,
  ],
  controllers: [GameController],
  providers: [GameService],
})
export class GameModule {}
