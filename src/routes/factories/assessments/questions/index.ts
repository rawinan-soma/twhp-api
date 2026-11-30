import { t } from "elysia";
import type { App } from "../../../..";
import { jwtPlugin } from "../../../../middleware/jwt";
import { BaseQuestionSelect } from "../../../../schema";
import { questionService } from "../../../../service/question";

export default (app: App) =>
  app.group("", { detail: { tags: ["factories"] } }, (group) =>
    group.use(jwtPlugin).get(
      "",
      async () => {
        return await questionService.getAllQuestions();
      },
      {
        detail: { description: "ดึงข้อมูลคำถาม" },
        response: { 200: t.Array(BaseQuestionSelect) },
      },
    ),
  );
