import { Worker } from "node:worker_threads";
import {
  computeScheduleNotification,
  validateScheduleNotification,
  type ScheduleResultNotification,
  type ScheduleNotificationContext,
  type ScheduleNotificationEvaluation,
} from "@getpaseo/protocol/schedule/result-notifications";

export { validateScheduleNotification };

export async function evaluateScheduleNotification(
  config: ScheduleResultNotification,
  context: ScheduleNotificationContext,
): Promise<ScheduleNotificationEvaluation> {
  validateScheduleNotification(config);
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const compute = ${computeScheduleNotification.toString()};
       parentPort.postMessage(compute(workerData.config, workerData.context));`,
      {
        eval: true,
        workerData: { config, context },
        resourceLimits: { maxOldGenerationSizeMb: 32 },
      },
    );
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error("正则匹配超时，请简化表达式"));
    }, 500);
    worker.once("message", (result: ScheduleNotificationEvaluation) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    });
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error("规则计算失败"));
    });
  });
}
