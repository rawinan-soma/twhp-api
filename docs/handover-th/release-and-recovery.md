# การปล่อยเวอร์ชันและการกู้คืน

repository นี้ไม่มี CI/CD คนที่มีสิทธิ์ SSH ปล่อยเวอร์ชันจาก laptop ผ่าน `Makefile` สองไฟล์ใน `deploy/` คำสั่งทุกตัวที่คุยกับ server ต้องระบุ `HOST` เอง จึงไม่มีคำสั่งใดยิงไปผิดเครื่องเพราะค่าเริ่มต้น

![แผนภาพเส้นทางของโค้ดและลำดับการปล่อย production](diagrams/release-flow.drawio.png)

รายละเอียดเต็มและเหตุผลของแต่ละขั้นอยู่ใน [Deployment](../deployment.md)

## สิ่งที่ laptop ของผู้ปล่อยต้องมี

- Laptop ต้องมี Docker ที่ใช้ buildx ได้ เพราะ production รับ image แบบ `linux/amd64` เท่านั้น
- ผู้ปล่อยต้อง login Docker Hub ด้วยบัญชีที่ push image `rawinan/twhp-elysia-api` ได้
- ผู้ปล่อยต้องมีสิทธิ์ SSH เข้า server และใช้ `docker` บนเครื่องนั้นได้
- โฟลเดอร์ `seed_data/` ต้องอยู่ที่ root ของ repository เพราะขั้นตอน build คัดลอกโฟลเดอร์นี้เข้า image แต่ Git ไม่ได้เก็บไว้
- Branch `main` หรือ `staging` ในเครื่องต้องตรงกับบน GitHub เพราะ `Makefile` อ่าน commit จาก branch ในเครื่อง

## การปล่อยขึ้น staging

คำสั่งแรกแสดงว่าไฟล์ใดบน server จะเปลี่ยนหรือถูกลบ โดยยังไม่เขียนอะไร

```bash
make -C deploy/staging diff HOST=<ssh host>
```

ถ้า `src/drizzle/schema.ts` เปลี่ยน ผู้ปล่อยต้องรัน `migrate` ก่อน `deploy` คำสั่งนี้จะถามยืนยันเมื่อการเปลี่ยน schema ทำให้ข้อมูลหาย

```bash
make -C deploy/staging migrate HOST=<ssh host>
make -C deploy/staging deploy HOST=<ssh host>
```

คำสั่ง `seed` มีไว้ใช้เมื่อ `seed_data/` เปลี่ยน คำสั่งนี้เขียนทับรหัสผ่านของเจ้าหน้าที่ทุกคนที่มาจาก seed จึงใช้กับ production ไม่ได้

## การปล่อยขึ้น production

คำสั่งนี้ปล่อย commit ล่าสุดของ `main` และหยุดเองก่อนแตะ container ถ้าขั้นตรวจขั้นใดไม่ผ่าน

```bash
make -C deploy/production deploy HOST=<ssh host>
```

ขั้น `fit-check` ตรวจแค่ว่าฐานข้อมูลมีตาราง คอลัมน์ และค่า enum ครบตามที่โค้ดต้องใช้ ขั้นนี้มองไม่เห็นคอลัมน์ที่เกินมา ชนิดข้อมูล หรือ `NOT NULL` ที่ต่างกัน ผู้ปล่อยจึงใช้ผลผ่านของขั้นนี้แทนการตรวจ SQL ไม่ได้

### SQL ที่ต้องรันก่อนปล่อยงานบน staging

production ไม่มี migration อัตโนมัติ และ container `migrate-prod` แค่พิมพ์ข้อความแล้วจบ งานที่รอปล่อยอยู่ตอนนี้ใช้ SQL ใน `deploy/production/` ตามลำดับนี้

| ลำดับ | ไฟล์ | ผลของไฟล์ |
|---|---|---|
| 1 | `invitations.sql` | ไฟล์นี้สร้างตาราง `Invitations` และล้มเหลวถ้ามีตารางอยู่แล้ว |
| 2 | `awards-consecutive-years.sql` | ไฟล์นี้เพิ่มคอลัมน์จำนวนปีของรางวัลทองต่อเนื่อง และไม่แก้ข้อมูลเดิม |
| 3 | `enroll-evaluators-nullable.sql` | ไฟล์นี้ให้คอลัมน์ผู้ประเมินใน `Enrolls` ว่างได้ และรันซ้ำได้ |
| 4 | `invitations-drop-personal-details.sql` | ไฟล์นี้ลบคำเชิญที่ยังไม่มีคนรับทั้งหมด แล้วลบคอลัมน์ชื่อและเบอร์โทร |

ผู้ปล่อยรู้ได้ว่าไฟล์ใดเคยรันไปแล้วจากคำสั่งอ่านอย่างเดียวนี้ ซึ่งรันบน server

```bash
docker exec -i twhp-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT
  to_regclass('public."Invitations"') IS NOT NULL AS file_1_done,
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name = 'Awards' AND column_name = 'consecutive_years') AS file_2_done,
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name = 'Enrolls' AND column_name = 'eval_doh_id' AND is_nullable = 'YES') AS file_3_done,
  to_regclass('public."Invitations"') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'Invitations' AND column_name = 'first_name') AS file_4_done;
SQL
```

ผู้ปล่อยสำรองฐานข้อมูลก่อนเริ่ม เพราะไฟล์ที่ 4 ลบข้อมูล และการสำรองที่ `deploy` ทำเองเกิดขึ้นหลังจากนั้น

```bash
make -C deploy/production backup HOST=<ssh host>
```

จากนั้นผู้ปล่อยคัดลอกไฟล์ SQL ที่ยังไม่เคยรันไปไว้บน server แล้วรันทีละไฟล์ตามลำดับ

```bash
docker exec -i twhp-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < <ไฟล์>.sql
```

ช่วงระหว่างไฟล์ที่ 4 กับการ `deploy` ต้องสั้นที่สุด เพราะ API เวอร์ชันเก่ายังอ่านคอลัมน์ที่ถูกลบ หน้ารายชื่อเจ้าหน้าที่ของ DOED จะตอบ 500 จนกว่า API ใหม่จะขึ้น ฟอร์มเชิญและฟอร์มรับคำเชิญของ frontend ต้องขึ้นพร้อมกันด้วย เพราะฟอร์มเก่าใช้กับ API ใหม่ไม่ได้

ผู้เขียนซ้อม SQL ทั้งสี่ไฟล์เมื่อวันที่ 29 ธันวาคม 2569 บน PostgreSQL 17 ชั่วคราวที่สร้างจาก schema ของ `main` และเอาตาราง `Invitations` ออก ทุกไฟล์รันผ่าน และ schema ที่ได้ตรงกับ schema ของ `staging` ทุกอย่างยกเว้นลำดับคอลัมน์ในตาราง `Awards` ซึ่งไม่มีผลกับโค้ด การซ้อมนี้ไม่ได้ใช้ข้อมูลจริงของ production

### การรวม staging เข้า main

การ merge `staging` เข้า `main` ในวันที่เขียนมี conflict สี่ไฟล์ คือ `AGENTS.md`, `CLAUDE.md`, `README.md` และ `docs/testing.md` ทั้งหมดเป็นเอกสาร ส่วนโค้ดรวมกันได้โดยไม่มี conflict เนื้อหาฝั่ง `staging` ใหม่กว่า ยกเว้นข้อความเกี่ยวกับ test ที่ PR 74 แก้ไปแล้วบน `main`

## การย้อนเวอร์ชัน

คำสั่งนี้พา production กลับไปใช้ image ที่รันอยู่ก่อนการปล่อยครั้งล่าสุด

```bash
make -C deploy/production rollback HOST=<ssh host> TAG=previous
```

คำสั่งย้อนเฉพาะโค้ด และไม่ย้อน schema หรือข้อมูล หลังจากรัน SQL ไฟล์ที่ 4 แล้ว `fit-check` จะปฏิเสธ image เก่าเพราะคอลัมน์ที่ image นั้นต้องใช้หายไป ทีมที่ปล่อยรอบนี้จึงต้องเตรียมแก้ไปข้างหน้า หรือเตรียม SQL ที่เพิ่มคอลัมน์กลับไว้ก่อน

## การสำรองและกู้คืนข้อมูล

ทุกครั้งที่ปล่อย production ระบบเขียนไฟล์ `pg_dump` ลง `~/twhp-backups` บน server เดียวกัน ไฟล์มีข้อมูลส่วนบุคคลและไม่ถูกลบอัตโนมัติ

การสำรองนี้มีช่องว่างสามเรื่องที่ผู้รับงานต้องรู้

- การสำรองเกิดเฉพาะตอนปล่อยเวอร์ชันหรือตอนมีคนสั่ง repository ไม่มีงานสำรองรายวัน
- ไฟล์สำรองอยู่บนเครื่องเดียวกับฐานข้อมูล ถ้าดิสก์ของเครื่องเสีย ทั้งสองอย่างจะหายพร้อมกัน
- `pg_dump` เก็บเฉพาะ PostgreSQL ส่วนไฟล์หลักฐานใน RustFS ไม่มีสคริปต์สำรองใน repository

### การซ้อมกู้คืน

ขั้นตอนนี้กู้ไฟล์สำรองลงฐานข้อมูลชั่วคราวและไม่แตะ production ผู้ซ้อมต้องใช้เครื่องที่ได้รับอนุญาตให้เก็บข้อมูลส่วนบุคคล

```bash
docker run -d --name twhp-restore-drill \
  -e POSTGRES_USER=admin -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=twhp \
  postgres:17-alpine
until docker exec twhp-restore-drill pg_isready -h 127.0.0.1 -U admin -d twhp; do sleep 1; done
docker exec -i twhp-restore-drill \
  pg_restore -U admin -d twhp --exit-on-error --no-owner < <ไฟล์สำรอง>.dump
docker exec twhp-restore-drill psql -U admin -d twhp \
  -c 'SELECT count(*) FROM "Accounts"' -c 'SELECT count(*) FROM "Covers"' -c 'SELECT count(*) FROM "Awards"'
docker rm -f -v twhp-restore-drill
```

ผู้ซ้อมเทียบจำนวนแถวกับ production แล้วจดเวลาที่ใช้ไว้ ผู้เขียนซ้อมคำสั่งชุดนี้กับข้อมูล seed เมื่อวันที่ 29 ธันวาคม 2569 และได้จำนวนแถวตรงกันทั้ง 16 ตาราง ส่วนการกู้จากไฟล์สำรองจริงและการกู้ทับ production ยังไม่มีบันทึกว่าเคยทดสอบ

## อาการที่พบได้หลังปล่อย

| อาการ | สาเหตุที่พบได้และวิธีตรวจ |
|---|---|
| หน้า health ตอบปกติ แต่ผู้ใช้ทำงานไม่ได้ | `/twhp/api/health` ตอบข้อความคงที่และไม่ตรวจฐานข้อมูล ผู้ดูแลต้องดู log ของ `api` และลองเรียก endpoint ที่อ่านฐานข้อมูล |
| เจ้าหน้าที่ไม่ได้รับ OTP | Worker อาจหยุดหรือส่ง SMTP ไม่ผ่าน ผู้ดูแลตรวจ log ของ `worker` เพราะ API ตอบสำเร็จตั้งแต่ตอนส่งงานเข้าคิว |
| อีเมลขาดข้อมูลที่เพิ่งเพิ่ม | Worker อาจยังเป็นเวอร์ชันเก่า ซึ่งไม่แจ้งข้อผิดพลาดเมื่อเจอข้อมูลที่ไม่รู้จัก ผู้ดูแลแก้ด้วยการปล่อย `api` และ `worker` จาก image เดียวกัน |
| Finalize สำเร็จแต่ไม่มีอีเมล | สถานะในฐานข้อมูลถือว่าถูกต้องแล้ว ผู้ดูแลต้องไม่สั่ง finalize ซ้ำ เพราะจะเกิดบันทึกสถานะและอีเมลซ้ำ |
| เปิดไฟล์หลักฐานไม่ได้ | ลิงก์ไฟล์มีอายุ 5 วินาที ผู้ดูแลขอลิงก์ใหม่แล้วเปิดทันทีก่อนสรุปว่า RustFS มีปัญหา |

คำสั่ง `make -C deploy/production logs HOST=<ssh host>` แสดง log ล่าสุดของ `api`, `worker` และ Nginx อาการอื่นและวิธีตรวจทีละขั้นอยู่ใน [Troubleshooting](../troubleshooting.md)
