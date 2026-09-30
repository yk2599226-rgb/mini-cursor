// 手写mini_cursor
// 使用vite基于react 创建todolist 项目 编程Agent 自动化

import 'dotenv/config';
import {ChatOpenAI} from '@langchain/openai';
import{
    HumanMessage,
    SystemMessage,
    AIMessage,
    ToolMessage
} from '@langchain/core/messages';
import {
    executeCommandTool,
    ReadFileTool,
    WriteFileTool,
    ListDirectoryTool,
    WORK_DIR
} from './all-tool.mjs';

import chalk from 'chalk'; //颜色输出 突出重点 

const model = new ChatOpenAI({
    modelName: 'deepseek-v4-pro',
    apiKey: process.env.OPENAI_API_KEY,
    temperature: 0,
    configuration: {
        baseURL: 'https://api.deepseek.com/v1',
    },
});
const tools=[
    executeCommandTool,
    ReadFileTool, 
    WriteFileTool, 
    ListDirectoryTool
]
const modelWithTools = model.bindTools(tools);
const case1=`
创建一个功能丰富的React todolist 应用：
1.创建项目 ：
echo -e "n\nn" | pnpm create vite react-todo-app --template 
react-ts
2.修改 src/App.tsx 实现完整功能的todolist：
-添加，删除，标记完成
-分类筛选（全部，未完成，已完成）
-统计信息显示
-localStorage 数据持久化
3.添加复杂样式
-渐变背景（蓝到紫）
-卡片阴影，圆角
-悬停效果
4.添加动画：
-添加/删除时过渡动画
-使用css transitions 
5.列出目录确定

注意：使用pnpm，功能要完整，样式要美观，要有动画效果

之后react-todo-app 项目中：
1.使用 pnpm install安装依赖
2.使用 pnpm dev 启动项目
3.在浏览器中访问 http://localhost:3000 查看应用
`
//Agent 执行函数 ReAct Todolist 应用
async function runAgentWithTools(query,maxIterations=30){
    const messages=[
        new SystemMessage(`你是一个项目管理助手，使用工具完成任务。
            当前工作目录：${WORK_DIR}（所有相对路径都基于它解析，禁止访问它之外的路径）
            工具：
            1.read_file：读取文件
            2.write_file：写入文件
            3.list_directory：列出目录
            4.execute_command：执行命令（支持workingDirectory参数）
            重要规则 - execute_command：
                - workingDirectory 参数会自动切换到指定目录，同样是相对当前工作目录解析
                - 当使用 workingDirectory 时，绝对不要在 command 中使用 cd
                - 错误示例：(command: "cd react-todo-app && pnpm install", workingDirectory: "react-todo-app")
                这是错误的！因为 workingDirectory 已经在 react-todo-app 目录了，再 cd react-todo-app 会找不到目录
                - 正确示例：(command: "pnpm install", workingDirectory: "react-todo-app")
                这样就对了！workingDirectory 已经切换到 react-todo-app，直接执行命令即可
                - 命令的输出（含报错）会原样返回给你，请依据输出判断成败，不要凭猜测继续

            回复要简洁，只说做了什么
            `),
        new HumanMessage(query)
    ];
    // ReAct 循环是Agent执行流程机制
    for(let i = 0;i < maxIterations;i++){
        // 轮次要写在循环体内：i 是 for 的块级变量，循环外访问不到
        console.log(chalk.bgGreen(`正在等待ai第${i + 1}次Ai思考`));
        const response = await modelWithTools.invoke(messages);
        messages.push(response);
        if (!response.tool_calls || response.tool_calls.length === 0) {
            console.log(`\n:AI最终回复 , ${response.content}\n`);
            return response.content;
        }
        for(const toolCall of response.tool_calls){
            const foundTool = tools.find(t=>t.name===toolCall.name);
            if(foundTool){
                const toolResult = await foundTool.invoke(toolCall.args);
                messages.push(new ToolMessage({
                    content:toolResult,
                    tool_call_id:toolCall.id,
                }));
                continue;
            }
            // 模型编了不存在的工具名也必须回一条 ToolMessage：
            // 每个 tool_call 都要有对应响应，否则下一次 invoke 会被接口判定为消息不完整而报错
            messages.push(new ToolMessage({
                content:`错误：不存在名为 ${toolCall.name} 的工具。可用工具：${tools.map(t=>t.name).join('、')}`,
                tool_call_id:toolCall.id,
            }));
        }
    }
    return messages[messages.length-1].content;
}
try {
    await runAgentWithTools(case1);
}catch (error) {
    console.error('Agent 执行错误:', error);
}

setTimeout(()=>{
    console.log('Agent 执行完成');
    process.exit(0);
},1000000);