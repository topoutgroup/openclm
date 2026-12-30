<#-- The same frame as the app's emails, in apps/api/src/email.ts. A text that is not set comes back as its key. -->
<#function brand key fallback="">
  <#local value = msg(key)>
  <#return (value == key)?then(fallback, value)>
</#function>
<#macro emailLayout>
<#local accent = brand("openclmAccent", "#ed650f")>
<#local logo = brand("openclmLogo")>
<#local support = brand("openclmSupport")>
<#local content><#nested></#local>
<#if content?is_markup_output><#local content = content?markup_string></#if>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<body style="margin:0;background:#0a0a0a">
<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;line-height:1.5;padding:40px"><div style="border-top:3px solid ${accent};padding-top:24px;max-width:600px">
<#if logo?has_content><p style="margin:0 0 16px"><img src="${logo}" alt="${realmName}" width="${brand("openclmLogoWidth")}" height="${brand("openclmLogoHeight")}" style="<#if brand("openclmLogoPlate") == "true">background:#ffffff;padding:8px 12px;border-radius:4px;</#if>border:0;color:#e3e3e3;font-size:16px"></p></#if>
<#if !logo?has_content || brand("openclmLogoKind") != "lockup"><p style="font-family:monospace;letter-spacing:.18em;color:${accent};font-size:11px">// ${realmName?upper_case}</p></#if>
${content?replace("<a ", "<a style=\"color:#ffffff;font-weight:bold\" ")?no_esc}
<#if support?has_content><p style="color:#9ca3af;font-size:13px"><a href="mailto:${support}" style="color:#e3e3e3">${support}</a></p></#if>
</div></div>
</body>
</html>
</#macro>
