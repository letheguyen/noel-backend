import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";
import { MembersModule } from "./members/members.module";
import { TasksModule } from "./tasks/tasks.module";
import { ResultsModule } from "./results/results.module";
import { AuthModule } from "./auth/auth.module";
import { RedisModule } from "./redis/redis.module";
import { AdminModule } from "./admin/admin.module";
import { SystemModule } from "./system/system.module";
import { GameModule } from "./game/game.module";
import { SecurityModule } from "./security/security.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRoot(process.env.MONGODB_URI),
    MembersModule,
    TasksModule,
    ResultsModule,
    AuthModule,
    RedisModule,
    AdminModule,
    SystemModule,
    GameModule,
    SecurityModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
