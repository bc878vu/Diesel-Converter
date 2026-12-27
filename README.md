# Diesel Converter v56

## Pehle yeh parhein

Yeh static release hai. Sirf public folder deploy karein. Is package se koi live database update, policy change, GitHub push ya production deploy nahi hua. Original ZIP mein icons nahi thay, is liye naye green/gold D icons banaye gaye hain. Existing Supabase project ka public config laga hua hai. Preview bhi usi project se connect karega. Write, delete aur permissions ke tests staging database par karein. Company optional hai. No-zoom aap ki requirement ke mutabiq rakha hai, jis se low-vision users ko mushkil ho sakti hai.

**Phone ka site data clear na karein.** Unsynced entries device par hoti hain. Pehle purani app mein drafts save aur pending records sync karein. v55 ke already-open tab mein v56 ka banner dikhana mumkin nahi jab tak naya JavaScript load na ho. Deploy ke baad app aur is site ke Chrome tabs band karein. Internet on kar ke same URL dobara kholein. Settings mein Version v56 check karein. Naya banner aaye to tap karein. Agle updates mein Record draft, calculator state, filters aur page restore hote hain. Password dobara enter karna hota hai.

## Vercel par static deploy

1. ZIP extract karein. Windows CMD mein extracted folder kholein. Local check ke liye `python verify.py` chalayein. Node 20+ ho to `node test.cjs` bhi chalayein. Local demo ke liye `python -m http.server 8000 --directory public` phir http://localhost:8000 kholein.
2. Existing Vercel project ke connected repository mein public folder aur release helper files isi structure mein rakhein. Git history aur existing project settings ka backup rakhein. Public ke andar purane conflicting files, minifier aur class-renaming script use na karein.
3. Vercel project mein Root Directory ko public, Framework Preset ko Other rakhein. Build command blank aur output directory root (.) rakhein. Koi npm dependency nahi hai. Pehle preview branch deploy karein. CLI alternative ke liye public mein `vercel link` se existing project select karein, phir `vercel` se preview banayein. CLI ke liye existing project root ko CLI upload ke relative set karein, public/public nahi.
4. Preview par neeche wali checks karein. Browser mein /sw.js khol kar version=56 check karein. Production ke liye tested commit ko connected production branch mein merge karein ya linked public directory se `vercel --prod` chalayein. Same origin rakhein taake saved session aur pending records mil sakein.
5. Har future release ke liye public files ki final edits ke baad extracted root se `python release.py 57` chalayein. Har deployment par naya, pehle se bara number use karein. Phir `python verify.py` aur `node test.cjs` chalayein. Helper HTML, version URLs, integrity values aur worker cache update karta hai. Is ke baad koi file edit, automatic newline conversion ya minification hashes tod dega. Git mein included .gitattributes rakhein. Rollback ke liye bhi last working files ko higher version se stamp karein.

## Har bug ka change aur test

| ID | Change | Phone ya staging par check |
|---|---|---|
| 01 | Header, active page aur footer ki alag grid rows | Home → Record → Calculator → History → Login kholein. Har page refresh karein. Neeche chaar tabs check karein. Logout/login repeat karein. |
| 02 | Header content ke mutabiq height le sakta hai | Android par large font aur keyboard ke saath Record ka pehla label dekhein. |
| 03 | Settings scroll, focus aur close handling | Landscape mein gear kholein. Last item Login/Logout ho. Back, outside tap aur Escape alag alag check karein. |
| 04 | Password reset, session status, name setup aur 429 wait | Logged out Record form bharein, Save dabayein. Wrong password par error aur correct par draft check karein. Refresh, logout aur login repeat karein. |
| 05 | Eight keypad rows aur landscape split | 360×640 aur 640×360 par 7 × 6 = 42, M+, MR aur history reuse karein. Neeche = aur 0 visible hon. |
| 06 | Separate scroll area aur compact form | Record ko scroll karein, Calculator ja kar wapas aayein. Position aur form check karein. |
| 07 | Tab click par update reload hata diya | Update banner ke saath History tap karein. History khuli rahe. |
| 08 | Page animations removed, unchanged rows reused | History ko beech mein scroll karein. Dusre staging device se ek row edit karein. 30 seconds baad position check karein. |
| 09 | Small input widths aur wrapping | 320px par date/time, long company aur large totals check karein. |
| 10 | Page, menu, login aur preview history states | History → row → Back → History → gear → Back → History → Back → Home. Record → Login → Back par Record khule. |
| 11 | Version URLs, integrity-checked atomic cache aur tap update | Staging par v56 khol kar draft banayein. Same origin par v57 deploy karein. Banner tap karein. Draft, version aur offline restart check karein. |
| 12 | kg/L input aur legacy display conversion | 10 L aur 0.832 enter karein. 8.32 KG check karein. Purani 832 entry ko list, preview, PDF aur Excel mein 0.832 dekhein. Legacy field ka database naam unchanged hai. Display ke liye 10 se badi values ko g/L maana hai. |
| 13 | 500-row pages aur stable ID order | Staging mein 1,003 rows × 10 L ke liye All par 10,030 L aur 1,003 records verify karein. |
| 14 | Empty write response ko success nahi mana | Staging mein admin se non-owned test row edit karein. Denial par Settings mein rejected change dekhein. Database policy verification baqi hai. |
| 15 | Rejected writes pause, Settings mein Retry/Discard aur logout warning | Offline test record save karein, logout warning cancel karein, online ho kar sync dekhein. Staging rejection ko Retry karein. Sirf dummy change Discard karein. |
| 16 | Active page par 25-second sync | History 5 minutes khuli rakhein. DevTools mein intervals dekhein. Hidden tab par periodic fetch nahi hona chahiye. |
| 17 | Range checks aur warnings | Temp 61 ya density 832 block hon. Future date, duplicate aur 2% se zyada KG mismatch par warning check karein. |
| 18 | Delete summary aur second confirmation | Dummy row Delete → vehicle/date/litres → Cancel. Row rahe. Sirf disposable staging row par Pakka delete try karein. |
| 19 | PNG long values, unique filenames aur share errors | Same date ki do photos download karein. Dono files alag hon. Android share sheet mein WhatsApp preview dekhein. |
| 20 | Empty export disabled, PDF filter aur text fitting | No-match search par downloads disabled hon. Search clear karein. PDF aur Excel print preview mein heading, total aur page numbers check karein. Excel layout unchanged hai. |
| 21 | Keyboard focus, semantic row buttons, active tab state | Keyboard se Tab aur Enter se row kholein. Tab dialog ke andar rahe. Escape se close karein. |
| 22 | Direct static deploy, no class renaming | Preview par verify.py checks ke baad app kholein. Console mein integrity errors na hon. |
| 23 | Repository-ready source aur release helper | Repo sync pending hai. Owner tested branch merge kar ke v56 tag banaye. Fresh checkout mein verify.py run karein. |
| 24 | Content Security Policy aur existing session storage | Staging mein visitor read-only, owner own edit/delete aur admin access check karein. Policies Supabase dashboard se confirm karein. Local session pehle ki tarah device par save hota hai. |
| 25 | Cached totals, history-clear confirmation, saved-by search, dynamic month/year, versioned manifest aur configurable contact | History offline reopen karein. Saver naam search karein. Monthly mein populated month dekhein. Clear history cancel karein. Settings version aur contact link verify karein. |

## Verification ka scope

Node mock tests mein login failure/success, draft return, logout, preview/menu Back, calculator, density, pagination aur rejected update check kiye. Synthetic 1, 495 aur 1,003 row reports openpyxl aur PyMuPDF se read kiye. Excel totals, print titles, footer aur PDF ke har page ki heading aur numbering check ki. 495 rows ki PDF 21 pages aur 1,003 ki 42 pages thi. Ye synthetic records hain. Original Supabase rows download ya modify nahi ki gayin.

Real browser rendering, installed Android PWA upgrade, actual Supabase login, admin RLS, WhatsApp sharing aur Vercel/GitHub deployment verify nahi hue. Supplied ZIP mein SQL v7 ya deploy_vercel.py nahi thay. Koi SQL permission change include nahi hai. Existing PDF engine Latin characters tak limited hai. Urdu names PDF mein question marks ban sakte hain.
