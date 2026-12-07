import { Controller, Get, UseGuards, Param, NotFoundException } from "@nestjs/common";
import { ParseObjectIdPipe } from "../security/parse-object-id.pipe";
import { TasksService } from "./tasks.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { AdminGuard } from "../auth/admin.guard";
import { SystemStatusGuard } from "../system/system-status.guard";

@Controller("tasks")
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @Get()
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getOpenTasks() {
    const tasks = await this.tasksService.getOpenTasks();
    return tasks.map((task) => ({
      id: task._id,
      descriptions: task.descriptions,
      TaskType: task.TaskType,
      Status: task.Status,
    }));
  }

  @Get("all")
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getAllTasks() {
    const tasks = await this.tasksService.getAllTasks();
    return tasks.map((task) => ({
      id: task._id,
      descriptions: task.descriptions,
      TaskType: task.TaskType,
      Status: task.Status,
    }));
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard, SystemStatusGuard)
  async getTaskDetails(@Param("id", ParseObjectIdPipe) id: string) {
    const task = await this.tasksService.findById(id);
    if (!task) {
      throw new NotFoundException("Task not found");
    }
    return {
      id: task._id,
      descriptions: task.descriptions,
      TaskType: task.TaskType,
      Status: task.Status,
    };
  }

  // POST /tasks/random was removed in 2026: a card is now drawn at random,
  // with slot limits, by POST /game/select.
}
