import { NextRequest, NextResponse } from 'next/server';
import { SAMPLE_MENU_PRESETS, parseMenuTextToItems, inferDietaryType, ScannedMenuItem } from '@/lib/menuScanner';
import { getFoodPhotoForDish, resolveDishPhoto } from '@/lib/foodImageSearch';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { imageBase64, imagesBase64, rawText, presetId, currency, clientApiKey } = body;

    // 1. If user selected a preset menu template
    if (presetId) {
      const preset = SAMPLE_MENU_PRESETS.find((p) => p.id === presetId);
      if (preset) {
        const items: ScannedMenuItem[] = preset.items.map((it) => ({
          id: 'scanned-' + Math.random().toString(36).substring(2, 9),
          name: it.name,
          category: it.category,
          price: it.price,
          description: it.description,
          is_veg: it.is_veg,
          image_url: getFoodPhotoForDish(it.name, it.category),
          selected: true,
        }));
        return NextResponse.json({ success: true, items, count: items.length, source: 'preset' });
      }
    }

    // 2. If user pasted raw menu text
    if (rawText && typeof rawText === 'string') {
      const items = parseMenuTextToItems(rawText);
      if (items.length > 0) {
        return NextResponse.json({ success: true, items, count: items.length, source: 'text_parse' });
      }
    }

    // 3. Multi-Image & Single-Image AI Vision Processing
    const images: string[] = Array.isArray(imagesBase64) && imagesBase64.length > 0
      ? imagesBase64
      : imageBase64
      ? [imageBase64]
      : [];

    const geminiKey = typeof clientApiKey === 'string' ? clientApiKey.trim() : '';

    if (images.length > 0) {
      if (!geminiKey) {
        return NextResponse.json(
          {
            success: false,
            error: 'Please enter your Gemini API key in the scanner to extract menu items.',
          },
          { status: 400 }
        );
      }

      let lastError = 'AI menu scanning failed. Please check your Gemini API key and try again.';
      let lastStatus = 502;

      try {
        const parts: any[] = [
          {
            text: `Analyze these physical restaurant menu photos (one or multiple pages). Extract all visible food and beverage items into a clean JSON array.
For each item, return:
- "name": string (dish title, e.g. "Rajma Rice", "Paneer Lazeez", "Daal Makhni", "Butter Naan")
- "category": string (e.g. "Main Course", "Paneer Curries", "Daal", "Indian Breads", "Rice")
- "price": number (numeric value only, extract the integer or float, omit currency symbols)
- "description": string (short description or ingredients from the menu, or a delicious 1-sentence culinary description)
- "is_veg": boolean (true for vegetarian/vegan, false for meat/poultry/fish/egg)
- "image_query": string (2-4 clean English words describing the exact dish for photo search, e.g. "grilled ribeye steak", "shrimp cocktail", "french onion soup", "butter naan")

Return ONLY valid JSON: [ { "name": "...", "category": "...", "price": 0, "description": "...", "is_veg": true, "image_query": "..." } ]`,
          },
        ];

        for (const img of images) {
          const mimeType = img.includes('image/png')
            ? 'image/png'
            : img.includes('image/webp')
            ? 'image/webp'
            : 'image/jpeg';
          const base64Data = img.replace(/^data:image\/[a-zA-Z]+;base64,/, '');
          parts.push({
            inlineData: { mimeType, data: base64Data },
          });
        }

        const candidateModels = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-1.5-flash'];
        let rawOutput: string | null = null;

        for (const modelName of candidateModels) {
          try {
            const response = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${geminiKey}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  contents: [{ parts }],
                  generationConfig: {
                    temperature: 0.2,
                    responseMimeType: 'application/json',
                  },
                }),
              }
            );

            if (response.ok) {
              const geminiData = await response.json();
              rawOutput = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || null;
              if (rawOutput) break;
              lastError = `Model ${modelName} returned an empty response.`;
            } else {
              lastStatus = response.status;
              const errData = await response.json().catch(() => null);
              lastError = errData?.error?.message || `Gemini API error (${response.status})`;
              console.warn(`Model ${modelName} failed (${response.status}):`, lastError);
            }
          } catch (modelErr: any) {
            lastError = modelErr?.message || `Model ${modelName} request failed`;
            console.warn(`Model ${modelName} call failed:`, modelErr);
          }
        }

        if (rawOutput) {
          const parsed = JSON.parse(rawOutput);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const items: ScannedMenuItem[] = await Promise.all(
              parsed.map(async (it: any) => {
                const name = String(it.name || 'Signature Dish');
                const category = String(it.category || 'Mains');
                const imageQuery = typeof it.image_query === 'string' ? it.image_query : undefined;
                const image_url = await resolveDishPhoto(name, category, imageQuery);

                return {
                  id: 'scanned-' + Math.random().toString(36).substring(2, 9),
                  name,
                  category,
                  price: Number(it.price) || 199,
                  description: String(it.description || ''),
                  is_veg: Boolean(it.is_veg ?? inferDietaryType(name)),
                  image_url,
                  selected: true,
                };
              })
            );

            return NextResponse.json({
              success: true,
              items,
              count: items.length,
              source: 'gemini_vision',
            });
          }
          lastError = 'No menu items could be detected in the uploaded image.';
          lastStatus = 422;
        }
      } catch (geminiError: any) {
        lastError = geminiError?.message || lastError;
        console.warn('Gemini vision extraction failed:', geminiError);
      }

      return NextResponse.json(
        { success: false, error: `Scan failed: ${lastError}` },
        { status: lastStatus }
      );
    }

    return NextResponse.json(
      { success: false, error: 'Please upload a menu photo, paste menu text, or select a sample preset.' },
      { status: 400 }
    );
  } catch (error: any) {
    console.error('Menu scan error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to scan menu' },
      { status: 500 }
    );
  }
}
