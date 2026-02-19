import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import { isReadOnlySql, stripSqlCodeFence } from "@/lib/spreadsheet";

export const runtime = "nodejs";

interface TextToSqlRequestBody {
  prompt?: unknown;
  schema?: unknown;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as TextToSqlRequestBody;
    const prompt =
      typeof body.prompt === "string" ? body.prompt.trim() : "";

    if (!prompt) {
      return NextResponse.json(
        { error: "A non-empty prompt is required." },
        { status: 400 },
      );
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            "GEMINI_API_KEY is not configured. Add it to your environment variables.",
        },
        { status: 500 },
      );
    }

    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL ?? "gemini-2.0-flash";
    const schemaText = JSON.stringify(body.schema ?? {}, null, 2);

    const response = await ai.models.generateContent({
      model,
      config: {
        temperature: 0,
        systemInstruction: [
          "You are a Text-to-SQL engine.",
          "Convert the user's natural language request into valid SQL.",
          "The primary table is named data.",
          "A helper table named cells(cell, row_index, col_index, value) is also available.",
          "Return SQL only. No markdown fences. No prose.",
        ].join(" "),
      },
      contents: `Table schema:\n${schemaText}\n\nUser request:\n${prompt}`,
    });

    const sql = stripSqlCodeFence(response.text ?? "");
    if (!sql) {
      return NextResponse.json(
        { error: "Gemini returned an empty SQL response." },
        { status: 502 },
      );
    }

    if (!isReadOnlySql(sql)) {
      return NextResponse.json(
        { error: "Gemini returned non-read-only SQL. Query blocked." },
        { status: 400 },
      );
    }

    return NextResponse.json({ sql });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to generate SQL from prompt.",
      },
      { status: 500 },
    );
  }
}
