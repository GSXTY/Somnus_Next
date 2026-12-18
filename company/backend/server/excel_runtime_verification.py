"""Synthetic frozen-runtime concurrency probe; never opens product configuration or accounts."""
import asyncio
import io
import json
import time
from zipfile import ZipFile, ZIP_DEFLATED


def workbook_bytes():
    output=io.BytesIO()
    parts={
      '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Synthetic" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>description</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>synthetic concurrency probe</t></is></c></row></sheetData></worksheet>',
    }
    with ZipFile(output,'w',ZIP_DEFLATED) as archive:
        for name,text in parts.items():archive.writestr(name,text)
    return output.getvalue()


def probe_app():
    import anyio
    import httpx
    from fastapi import FastAPI, Request
    from ai_assistant.feedback_excel_import import preview_workbook
    app=FastAPI()
    @app.post('/synthetic/parse')
    async def parse(request:Request):
        data=await request.body()
        result=await anyio.to_thread.run_sync(lambda:preview_workbook(data,'synthetic.xlsx',source_id='synthetic',mapping={'description':'A'}))
        return {'rows':len(result['rows'])}
    @app.get('/synthetic/status')
    async def status():
        def inspect():time.sleep(.03);return {'ready':True}
        return await anyio.to_thread.run_sync(inspect)
    @app.get('/health')
    async def health():return {'healthy':True}
    return app


async def exercise(client):
        raw=workbook_bytes()
        parse_job=asyncio.create_task(client.post('/synthetic/parse',content=raw))
        statuses=[];health_count=0
        for _ in range(32):
            statuses.append(asyncio.create_task(client.get('/synthetic/status')))
            response=await asyncio.wait_for(client.get('/health'),1)
            if response.status_code!=200:raise RuntimeError('Synthetic health failed')
            health_count+=1
            await asyncio.sleep(.003)
        parsed=await asyncio.wait_for(parse_job,5)
        if parsed.status_code!=200 or parsed.json().get('rows')!=1:raise RuntimeError('Synthetic Excel parse failed')
        results=await asyncio.wait_for(asyncio.gather(*statuses),5)
        if any(response.status_code!=200 for response in results):raise RuntimeError('Synthetic status failed')
        return {'excel_rows':1,'health_ok':health_count,'status_ok':len(results),'runtime_concurrency':True}


async def concurrency_probe():
    import socket
    import httpx
    import uvicorn
    app=probe_app()
    listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    listener.bind(('127.0.0.1',0));listener.listen();listener.setblocking(False)
    port=listener.getsockname()[1]
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,access_log=False,log_level='error',lifespan='off',timeout_graceful_shutdown=1))
    running=asyncio.create_task(server.serve(sockets=[listener]))
    try:
        for _ in range(500):
            if server.started:break
            if running.done():raise RuntimeError('Synthetic HTTP server stopped before ready')
            await asyncio.sleep(.01)
        else:raise RuntimeError('Synthetic HTTP server failed to start')
        async with httpx.AsyncClient(base_url='http://127.0.0.1:'+str(port),trust_env=False) as client:
            result=await exercise(client)
            result['transport']='loopback-http'
            return result
    finally:
        server.should_exit=True
        try:await asyncio.wait_for(running,3)
        finally:listener.close()


def run_concurrency_probe():
    return asyncio.run(concurrency_probe())