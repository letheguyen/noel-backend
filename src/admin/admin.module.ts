import { Module } from "@nestjs/common";
import { AdminController } from "./admin.controller";
import { MembersModule } from "../members/members.module";
import { AuthModule } from "../auth/auth.module";
import { ResultsModule } from "../results/results.module";

@Module({
  imports: [MembersModule, AuthModule, ResultsModule],
  controllers: [AdminController],
})
export class AdminModule {}
