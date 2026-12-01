import { NextRequest, NextResponse } from 'next/server';
import { getFoodPhotoForDish, getFoodPhotoOptions, fetchWikiFoodImages, FoodPhotoResult } from '@/lib/foodImageSearch';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q') || '';
  const category = searchParams.get('category') || undefined;

  if (!q.trim()) {
    return NextResponse.json({ success: false, error: 'Query parameter q is required' }, { status: 400 });
  }

  const primaryPhoto = getFoodPhotoForDish(q, category);
  const curatedOptions = getFoodPhotoOptions(q, category);
  
  // Also fetch live web dish photos
  const webOptions = await fetchWikiFoodImages(q);

  // Combine and deduplicate
  const seenUrls = new Set<string>();
  const combinedOptions: FoodPhotoResult[] = [];

  for (const opt of [...webOptions, ...curatedOptions]) {
    if (!seenUrls.has(opt.url)) {
      seenUrls.add(opt.url);
      combinedOptions.push(opt);
    }
  }

  return NextResponse.json({
    success: true,
    query: q,
    primaryPhoto: webOptions[0]?.url || primaryPhoto,
    options: combinedOptions.slice(0, 9),
  });
}
